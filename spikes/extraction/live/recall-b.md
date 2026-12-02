# GDELT recall checks

Run at 2026-12-02T17:52:19.355Z; windows end at 2026-12-02T17:00:00.000Z.

## Window lengths

| Query | Window | Articles | Per 6 hours | Note |
| --- | --- | --- | --- | --- |
| gdelt-us | 6h | 0 | 0.0 |  |
| gdelt-us | 24h | 17 | 4.3 |  |
| gdelt-us | 72h | 0 | 0.0 | failed: GDELT: HTTP 429: Please limit requests to one every 5 seconds or contact kalev.leetaru5@gmail.com for  |
| gdelt-us | 168h | 0 | 0.0 | failed: GDELT: HTTP 429: Please limit requests to one every 5 seconds or contact kalev.leetaru5@gmail.com for  |
| gdelt-ca | 6h | 0 | 0.0 |  |
| gdelt-ca | 24h | 0 | 0.0 | failed: api.gdeltproject.org: fetch failed (UND_ERR_CONNECT_TIMEOUT) after 4 tries |
| gdelt-ca | 72h | 0 | 0.0 | failed: api.gdeltproject.org: fetch failed (UND_ERR_CONNECT_TIMEOUT) after 4 tries |
| gdelt-ca | 168h | 0 | 0.0 | failed: GDELT: HTTP 429: Please limit requests to one every 5 seconds or contact kalev.leetaru5@gmail.com for  |

## Single words, sourcecountry:US, last 24 hours

| Query | Articles | Note |
| --- | --- | --- |
| "power outage" | 0 | failed: GDELT: HTTP 429: Please limit requests to one every 5 seconds or contact kalev.leetaru5@gmail.com for  |
| blackout | 0 | failed: GDELT: HTTP 429: Please limit requests to one every 5 seconds or contact kalev.leetaru5@gmail.com for  |
| "without power" | 0 | failed: api.gdeltproject.org: fetch failed (UND_ERR_CONNECT_TIMEOUT) after 4 tries |
| "power cut" | 0 | failed: api.gdeltproject.org: fetch failed (UND_ERR_CONNECT_TIMEOUT) after 4 tries |
| "lost power" | 2 |  |
| union of the five phrases | 2 |  |

## Without sourcecountry, last 2 hours

0 articles. By source country: .

US-sourced in that list: 0; found by the sourcecountry:US query for the same 2 hours: 0; of the list's US articles, the US query has 0.

## Known stories

### Pend Oreille PUD, WA: a turkey at the Box Canyon substation, 28 Nov 2026

Known links: https://www.yahoo.com/news/articles/pend-oreille-power-outage-caused-035942849.html, https://hyperlocalloop.com/pend-oreille-pud-restores-power-after-turkey-disrupts-box-canyon-substation

- `turkey ("power outage" OR blackout OR "without power" OR "power cut" OR "lost power")`, 2026-11-28 to 2026-12-01: 0 articles, 0 of the known links (failed: api.gdeltproject.org: fetch failed (UND_ERR_CONNECT_TIMEOUT) after 4 tries)
- `"Pend Oreille"`, 2026-11-28 to 2026-12-01: 0 articles, 0 of the known links (failed: GDELT: HTTP 429: Please limit requests to one every 5 seconds or contact kalev.leetaru5@gmail.com for )
