# CS1 archive migration report

Written by `npm run migrate:cs1` from `data/raw/cs1/CyberSquirrel-map_data.csv`, with coordinates from GeoNames (cities500.zip sha256 `a059822a281aff0e8cf2635d2f31b29a51cd83fd8437b48dad433528d26b5154`) and the reviewed lines in `data/overrides/geocode.csv` and `data/overrides/corrections.csv`. Don't edit it by hand: fix the cause and re-run.

## Summary

| | |
| --- | ---: |
| Archive rows | 2578 |
| Published incidents | 2570 |
| Merged into another row | 8 |
| Placed at a city | 2444 (95.1% of published) |
| Placed at a region only | 93 |
| Placed at a country only | 33 |
| Not placed | 0 |
| Placed by a line in data/overrides/geocode.csv | 337 |
| Corrected from their sources (data/overrides/corrections.csv) | 2 |
| Archive problems noted | 40 |

## Duplicates

### Merged automatically (same link, date, animal and city)

- cs1-0020 → cs1-0018
- cs1-0446 → cs1-0445
- cs1-0907 → cs1-0906
- cs1-0945 → cs1-0944
- cs1-1361 → cs1-1360
- cs1-1366 → cs1-1364
- cs1-1716 → cs1-1715
- cs1-2318 → cs1-2317

### Links cited by more than one row (51), for a person to check

- cs1-0273, cs1-0275: http://www.ktvz.com/news/four-hour-power-outage-hits-busy-eastside-bend-area/665157807
- cs1-0298, cs1-0299: https://twitter.com/tipmontremc/status/928319238976221191
- cs1-0310, cs1-0311: http://www.themountainpress.com/news/animals-cause-power-outages/article_345eebe3-b8c4-5877-900e-db1f9ffafc21.html
- cs1-0407, cs1-0460: http://www.wbko.com/content/news/Monday-morning-power-outage-caused-by-birds-in-an-Auburn-substation-437761553.html
- cs1-0416, cs1-0476: https://www.fredericknewspost.com/news/disasters_and_accidents/squirrel-causes-power-outage-in-urbana/article_19271f66-2d8b-5503-b653-7c0d802470e2.html
- cs1-0444, cs1-0445, cs1-0446: http://www.theledger.com/news/20170807/power-outage-has-left-downtown-fort-meade-in-dark-again
- cs1-0499, cs1-0500: http://www.heraldmailmedia.com/news/local/official-animal-likely-caused-hagerstown-power-outage/article_eef5a426-bbea-5838-a8ae-7b8dbb6af415.html
- cs1-0718, cs1-0726: https://www.williamsnews.com/news/2017/mar/14/squirrel-takes-out-power-williams-grand-canyon/
- cs1-0776, cs1-0787: http://www.theaustralian.com.au/news/nation/flaming-crows-bird-on-wire-sparks-bushfire/news-story/22148adfcc118eae0ca015ab426392ce
- cs1-0813, cs1-1246: http://www.dailysunnews.com/news/2015/dec/29/squirrel-causes-power-outage/
- cs1-0816, cs1-0820, cs1-0824, cs1-0854: http://www.mailtribune.com/news/20161208/flying-turkeys-cause-power-outages-in-east-medford
- cs1-0853, cs1-1306: http://www.kpax.com/story/30464085/squirrel-blamed-for-missoula-power-outage
- cs1-0877, cs1-0878: http://www.4029tv.com/article/power-outages-reported-in-benton-county/7146566
- cs1-0883, cs1-0884: http://alliancetimes.com/a-bird-and-a-squirrel-cause-power-outages/
- cs1-0943, cs1-0967: http://khns.org/apt-birds-to-blame-for-two-recent-power-outages
- cs1-0978, cs1-1355, cs1-1447: http://www.siliconvalleypower.com/svp-and-community/outages-and-alerts/outages/outage-history
- cs1-1035, cs1-1038: http://dnews.com/local/bird-knocks-out-power-in-pullman/article_149cd8af-e9ba-5d7a-9aa7-8016a05cc022.html
- cs1-1041, cs1-1042: http://www.sharonherald.com/news/local_news/critters-blamed-for-power-outages/article_13244a96-d9bd-5417-9ea5-126ac3b86ec7.html
- cs1-1128, cs1-1179, cs1-1228, cs1-1402, cs1-1435, cs1-1469, cs1-2056, cs1-2267, cs1-2272, cs1-2275, cs1-2276, cs1-2277, cs1-2279, cs1-2358, cs1-2359, cs1-2360, cs1-2361, cs1-2362, cs1-2377, cs1-2378: http://www.vermontelectric.coop/outage
- cs1-1265, cs1-1948: http://www.rp-online.de/nrw/staedte/moenchengladbach/taube-explodiert-auf-oberleitung-92-zuege-betroffen-aid-1.4228819
- cs1-1294, cs1-1295: http://www.thestarpress.com/story/news/local/2015/11/17/4800-without-power-delaware-co/75963532/
- cs1-1313, cs1-1318: http://www.tennessean.com/story/news/local/sumner/gallatin/2015/11/02/squirrel-causes-gallatin-power-outage/75036394/
- cs1-1328, cs1-1352: http://www.tennessean.com/story/news/local/wilson/2015/10/12/squirrel-causes-wilson-county-power-outage/73806902/
- cs1-1360, cs1-1361, cs1-1364, cs1-1366: http://www.examiner.net/article/20151007/NEWS/151009240/1994/NEWS
- cs1-1367, cs1-1578: http://www.haz.de/Hannover/Aus-den-Stadtteilen/Sued/Ratte-legt-Teile-Bemerodes-lahm
- cs1-1511, cs1-1512: http://wgnsradio.com/med-power-outage-saturday-morning-cms-27108
- cs1-1527, cs1-1842: http://www.newsobserver.com/news/local/community/southwest-wake-news/article23762266.html
- cs1-1552, cs1-1586: http://www.brainerddispatch.com/news/3753078-man-vs-bird-ospreys-culprits-outages-again
- cs1-1664, cs1-1666, cs1-1671: http://www.pqbnews.com/news/289465301.html
- cs1-1717, cs1-1725: http://www.krbd.org/2014/11/12/bird-strike-likely-in-wednesday-power-outage/
- cs1-1726, cs1-1820: http://www.nordbayerischer-kurier.de/nachrichten/biber-knabbert-baum-und-loest-stromausfall-im-landkreis
- cs1-1753, cs1-1755: http://www.ktuu.com/news/news/ravens-beavers-cause-power-outages-in-willow/29243686
- cs1-1777, cs1-1782: http://www.stratfordbeaconherald.com/2014/09/24/stratford-power-outage-caused-by-squirrel-says-festival-hydro-official
- cs1-1785, cs1-1787: http://www.thenewscenter.tv/home/headlines/Power-Out-in-Portion-of-Marietta-276455131.html
- cs1-1903, cs1-1904: http://www.oregonlive.com/tualatin/index.ssf/2014/06/squirrel_in_pge_substation_kno.html
- cs1-1964, cs1-2226, cs1-2348: http://www.elancasti.com.ar/info-gral/2014/4/28/paloma-provoco-apagon-casi-horas-229384.html
- cs1-1975, cs1-2339: http://www.primerahora.com/noticias/puerto-rico/nota/cuandolosanimalesatacannuestrosservicios-1006761/
- cs1-2114, cs1-2138: http://www.radioiowa.com/2013/09/10/wayward-bird-causes-power-outage-in-three-counties/
- cs1-2154, cs1-2167: http://www.ironmountaindailynews.com/page/content.detail/id/541819/Squirrel-causes-power-outage.html?nav=5002
- cs1-2278, cs1-2564: http://www.tnonline.com/2012/oct/29/squirrel-causes-blackout-360-homes
- cs1-2309, cs1-2313: http://articles.aberdeennews.com/2012-05-29/news/31879976_1_power-outages-power-lines-squirrel
- cs1-2357, cs1-2363: http://www.wilsoncountynews.com/news/2011-10-05/Local/FELPS_eyes_squirrel_as_cause_for_outage.html
- cs1-2404, cs1-2405: http://www.kpq.com/power-restored-two-outages-caused-animals/
- cs1-2421, cs1-2426: http://www.upi.com/Odd_News/2010/05/20/Outage-causing-bird-gets-new-home/80791274379674/
- cs1-2465, cs1-2472, cs1-2550: http://www.newstimes.com/news/article/Squirrel-strikes-again-in-Danbury-218472.php
- cs1-2489, cs1-2490: http://www.foxnews.com/story/2007/11/20/squirrels-cause-power-outage-leave-hundreds-in-dark-in-two-midwest-cities.html
- cs1-2542, cs1-2544: http://greenspun.com/bboard/q-and-a-fetch-msg.tcl?msg_id=002e61
- cs1-2551, cs1-2552: http://www.newstimes.com/bayarea/article/Power-Outages-Blamed-on-Squirrel-Crow-2979635.php
- cs1-2561, cs1-2572: http://www.nytimes.com/1994/08/03/business/bugs-and-squirrels-gnaw-away-nasdaq-s-image.html
- cs1-2567, cs1-2570: http://tuftsdaily.com/features/2015/12/10/flashback-friday-squirrel-wreaks-havoc-tufts-power-lines-1989/
- cs1-2574, cs1-2575: https://news.google.com/newspapers?nid=1356&dat=19840905&id=2GAzAAAAIBAJ&sjid=RgYEAAAAIBAJ&pg=7101,1814800&hl=en

### Same date, city and animal on more than one row (10), for a person to check

- cs1-0030, cs1-0031: 2018-11-26 · Roanoke · squirrel
- cs1-0498, cs1-0502: 2017-07-14 · Valemount · bird
- cs1-0594, cs1-0595: 2017-06-05 · Bowling Green · bird
- cs1-0664, cs1-0665, cs1-0666: 2017-04-23 · Bowling Green · squirrel
- cs1-0959, cs1-0962: 2016-08-23 · Whately · bird
- cs1-1200, cs1-1201: 2016-02-29 · Austin · bird
- cs1-1739, cs1-1740: 2014-10-29 · Muskegon · squirrel
- cs1-1825, cs1-1826: 2014-08-05 · Masterton · bird
- cs1-2204, cs1-2206: 2013-06-25 · Roanoke · squirrel
- cs1-2242, cs1-2243: 2013-05-17 · Tampa · squirrel

## Misfiled regions, resolved by trying other readings

- cs1-0128 Hibbing: US/MH → US/MN: city found
- cs1-0138 Canoe: US/BC → CA/BC: city found
- cs1-0144 Falls City: US/NB → US/NE: city found
- cs1-0147 Hermitage: US/PN → US/PA: city found
- cs1-1022 Beaver Creek: CA/MN → CA/MB: city found
- cs1-1075 West St. Paul: CA/MN → CA/MB: city found
- cs1-1525 Regina: US/SK → CA/SK: city found
- cs1-1735 Fredericton: US/NB → CA/NB: city found
- cs1-1777 Stratford: US/ON → CA/ON: city found
- cs1-2411 Centerville: US/IO → US/IA: city found

## Corrected from their sources (2)

Each change is a line in `data/overrides/corrections.csv`, made after checking the row against its source; the incident's notes say what changed.

- cs1-0885: date 2016-10-20 → 2016-10-21; customers 27000 → 26831; duration_min null → 185; targets (none) → hospital, traffic_signals (https://www.denverpost.com/2016/10/21/aurora-power-outage-raccoon-electrocuted/, https://www.denver7.com/news/front-range/aurora/power-out-for-thousands-in-aurora, https://www.cbsnews.com/colorado/news/power-outage-caused-by-raccoon/)
- cs1-1029: customers null → 3700 (https://dailyinterlake.com/news/2016/jul/08/power-restored-after-squirrel-caused-outage-6/)

## Places to check: low confidence (101 places)

Each was placed at its region or country. Look the place up, then add its line below to `data/overrides/geocode.csv` with lat, lon and precision filled in, and re-run.

| Incidents | Place | Placed at | Why |
| --- | --- | --- | --- |
| cs1-1409 | AR | country (-34.61315, -58.37723) | no city given; placed at the capital, Buenos Aires |
| cs1-2438 | AT | country (48.20849, 16.37208) | no city given; placed at the capital, Vienna |
| cs1-2506 | BB | country (13.10732, -59.62021) | no city given; placed at the capital, Bridgetown |
| cs1-0114 | DE | country (52.52437, 13.41053) | no city given; placed at the capital, Berlin |
| cs1-2511 | ES | country (40.4165, -3.70256) | no city given; placed at the capital, Madrid |
| cs1-1087 | KE | country (-1.28333, 36.81667) | no city given; placed at the capital, Nairobi |
| cs1-2052 | MX | country (19.42847, -99.12766) | no city given; placed at the capital, Mexico City |
| cs1-0218 | NL | country (52.37403, 4.88969) | no city given; placed at the capital, Amsterdam |
| cs1-2038 | TR | country (39.91987, 32.85427) | no city given; placed at the capital, Ankara |
| cs1-0169 | US | country (38.89511, -77.03637) | no city given; placed at the capital, Washington |
| cs1-0130 | BC, CA | region (49.24966, -123.11934) | no city given; placed at the region's most populous place, Vancouver |
| cs1-2226 | Buenos Aires, AR | region (-38.00042, -57.5562) | no city given; placed at the region's most populous place, Mar del Plata |
| cs1-2436 | Cumbria, GB | country (51.50853, -0.12574) | no city given; placed at the capital, London |
| cs1-1074 | Hualien County, TW | region (23.97694, 121.60444) | no city given; placed at Hualien City, named in the region column |
| cs1-0705 | Kampong Speu, KH | region (11.45332, 104.52085) | no city given; placed at the region's most populous place, Kampong Speu |
| cs1-0008 | Kyushu, JP | country (35.6895, 139.69171) | no city given; placed at the capital, Tokyo |
| cs1-0177 | MA, US | region (42.35843, -71.05977) | no city given; placed at the region's most populous place, Boston |
| cs1-2544 | NM, US | region (35.08449, -106.65114) | no city given; placed at the region's most populous place, Albuquerque |
| cs1-0636 | SCT, GB | region (55.86515, -4.25763) | no city given; placed at the region's most populous place, Glasgow |
| cs1-1300, cs1-1324, cs1-1405 | SK, CA | region (52.13238, -106.66892) | no city given; placed at the region's most populous place, Saskatoon |
| cs1-0150 | TX, US | region (29.76328, -95.36327) | no city given; placed at the region's most populous place, Houston |
| cs1-2362 | VT, US | region (44.47588, -73.21207) | no city given; placed at the region's most populous place, Burlington |
| cs1-0219 | WI, US | region (43.0389, -87.90647) | no city given; placed at the region's most populous place, Milwaukee |
| cs1-1890 | Aberdeen, MI, US | region (42.33143, -83.04575) | city not found; placed at the region's most populous place, Detroit |
| cs1-0045 | Altai, Soltonsky, RU | country (55.75204, 37.61781) | city not found; placed at the capital, Moscow |
| cs1-0577 | Arcadia, WA, US | region (47.60621, -122.33207) | city not found; placed at the region's most populous place, Seattle |
| cs1-2414 | Bohol, Manila, PH | region (14.6042, 120.9822) | city not found; placed at Manila, named in the region column |
| cs1-2343 | Brooke, OH, US | region (39.96118, -82.99879) | city not found; placed at the region's most populous place, Columbus |
| cs1-0353 | Buncombe, NC, US | region (35.22709, -80.84313) | city not found; placed at the region's most populous place, Charlotte |
| cs1-1502 | Campeche, PE | country (-12.04318, -77.02824) | city not found; placed at the capital, Lima |
| cs1-1357 | Canterbury, NZ | country (-41.28664, 174.77557) | city not found; placed at the capital, Wellington |
| cs1-1920 | Cascajal, Veracruz, MX | region (19.18095, -96.1429) | city not found; placed at the region's most populous place, Veracruz |
| cs1-2566 | Center Township, OH, US | region (39.96118, -82.99879) | city not found; placed at the region's most populous place, Columbus |
| cs1-0618 | Center Township, PA, US | region (39.95238, -75.16362) | city not found; placed at the region's most populous place, Philadelphia |
| cs1-1387 | Cerro Gordo, IA, US | region (41.60054, -93.60911) | city not found; placed at the region's most populous place, Des Moines |
| cs1-0317 | CHABLAIS, FRS, FR | country (48.85341, 2.3488) | city not found; placed at the capital, Paris |
| cs1-1522 | Chief Lake, BC, CA | region (49.24966, -123.11934) | city not found; placed at the region's most populous place, Vancouver |
| cs1-1543 | Christian, KY, US | region (38.25424, -85.75941) | city not found; placed at the region's most populous place, Louisville |
| cs1-2042 | Contra Costa, CA, US | region (34.05223, -118.24368) | city not found; placed at the region's most populous place, Los Angeles |
| cs1-1398 | Coulmer Orgères, Coulmer, FR | country (48.85341, 2.3488) | city not found; placed at the capital, Paris |
| cs1-1419 | Dattenhausen, Dillingen, DE | region (49.35557, 6.72781) | city not found; placed at Dillingen, named in the region column |
| cs1-0246 | Desert National Park, Rajasthan, IN | region (26.91962, 75.78781) | city not found; placed at the region's most populous place, Jaipur |
| cs1-1856 | Djursland, Syddjurs, DK | country (55.67594, 12.56553) | city not found; placed at the capital, Copenhagen |
| cs1-0373 | Dukwi, BW | country (-24.65451, 25.90859) | city not found; placed at the capital, Gaborone |
| cs1-0597 | Enterprise, FL, US | region (30.33218, -81.65565) | city not found; placed at the region's most populous place, Jacksonville |
| cs1-0034 | Erie, NY, US | region (40.71427, -74.00597) | city not found; placed at the region's most populous place, New York City |
| cs1-2256 | Essex, GB | country (51.50853, -0.12574) | city not found; placed at the capital, London |
| cs1-1136, cs1-1156 | Eurobodalla Shire, NSW, AU | region (-33.86785, 151.20732) | city not found; placed at the region's most populous place, Sydney |
| cs1-0230 | Fermanagh, IE | country (53.33306, -6.24889) | city not found; placed at the capital, Dublin |
| cs1-1794 | Fife, SCT, GB | region (55.86515, -4.25763) | city not found; placed at the region's most populous place, Glasgow |
| cs1-0027 | Fortis, BC, CA | region (49.24966, -123.11934) | city not found; placed at the region's most populous place, Vancouver |
| cs1-1947 | Gemfields, QLD, AU | region (-27.46794, 153.02809) | city not found; placed at the region's most populous place, Brisbane |
| cs1-1475 | Hawkes Bay, NZ | country (-41.28664, 174.77557) | city not found; placed at the capital, Wellington |
| cs1-0984 | Hopewell, NY, US | region (40.71427, -74.00597) | city not found; placed at the region's most populous place, New York City |
| cs1-1850 | Horrey County, SC, US | region (34.00071, -81.03481) | city not found; placed at the region's most populous place, Columbia |
| cs1-1887 | Illerkirchberg, Baden-Württemberg, DE | region (48.78232, 9.17702) | city not found; placed at the region's most populous place, Stuttgart |
| cs1-1711 | Imperial Valley, CA, US | region (34.05223, -118.24368) | city not found; placed at the region's most populous place, Los Angeles |
| cs1-2499 | Irving, OH, US | region (39.96118, -82.99879) | city not found; placed at the region's most populous place, Columbus |
| cs1-1115 | Julep, AK, US | region (61.21806, -149.90028) | city not found; placed at the region's most populous place, Anchorage |
| cs1-2113 | Kalmarsund, SE | country (59.32938, 18.06871) | city not found; placed at the capital, Stockholm |
| cs1-1853 | Lahanton, NV, US | region (36.17497, -115.13722) | city not found; placed at the region's most populous place, Las Vegas |
| cs1-2158 | Lamorinda, CA, US | region (34.05223, -118.24368) | city not found; placed at the region's most populous place, Los Angeles |
| cs1-1350 | Lauderdale, AL, US | region (34.7304, -86.58594) | city not found; placed at the region's most populous place, Huntsville |
| cs1-1135 | Lebanon, SC, US | region (34.00071, -81.03481) | city not found; placed at the region's most populous place, Columbia |
| cs1-0767 | Liberty Grove, WI, US | region (43.0389, -87.90647) | city not found; placed at the region's most populous place, Milwaukee |
| cs1-2143 | Macaúba, BR | country (-15.77972, -47.92972) | city not found; placed at the capital, Brasília |
| cs1-0698 | Malvern, KS, US | region (37.69224, -97.33754) | city not found; placed at the region's most populous place, Wichita |
| cs1-0833 | Manawatu, NZ | country (-41.28664, 174.77557) | city not found; placed at the capital, Wellington |
| cs1-0777 | Matyville, SC, US | region (34.00071, -81.03481) | city not found; placed at the region's most populous place, Columbia |
| cs1-1059 | Molokai, HI, US | region (21.30694, -157.85833) | city not found; placed at the region's most populous place, Honolulu |
| cs1-2435 | Normandy, Bogota, CO | region (4.60971, -74.08175) | city not found; placed at Bogotá, named in the region column |
| cs1-1134 | Okanagan, BC, CA | region (49.24966, -123.11934) | city not found; placed at the region's most populous place, Vancouver |
| cs1-0220 | Ontario, CA | country (45.41117, -75.69812) | city not found; placed at the capital, Ottawa |
| cs1-1681 | Pasco, PA, US | region (39.95238, -75.16362) | city not found; placed at the region's most populous place, Philadelphia |
| cs1-2518 | Pendleton, BC, CA | region (49.24966, -123.11934) | city not found; placed at the region's most populous place, Vancouver |
| cs1-0360 | Pequea Township, MO, US | region (39.09973, -94.57857) | city not found; placed at the region's most populous place, Kansas City |
| cs1-0237 | Pernon, FI | country (60.16952, 24.93545) | city not found; placed at the capital, Helsinki |
| cs1-0125 | Pike Township, PA, US | region (39.95238, -75.16362) | city not found; placed at the region's most populous place, Philadelphia |
| cs1-0862, cs1-1183 | Pinewood, ON, CA | region (43.65333, -79.38389) | city not found; placed at the region's most populous place, Toronto |
| cs1-0063 | Portland, MA, US | region (42.35843, -71.05977) | city not found; placed at the region's most populous place, Boston |
| cs1-1431 | Santa Rosa, Buenos Aires, AR | region (-38.00042, -57.5562) | city not found; placed at the region's most populous place, Mar del Plata |
| cs1-1961 | Seqoyah, OH, US | region (39.96118, -82.99879) | city not found; placed at the region's most populous place, Columbus |
| cs1-1086 | South Burnett, QLD, AU | region (-27.46794, 153.02809) | city not found; placed at the region's most populous place, Brisbane |
| cs1-1465 | South Strand, SC, US | region (34.00071, -81.03481) | city not found; placed at the region's most populous place, Columbia |
| cs1-0098 | St. Martin, LA, US | region (29.95465, -90.07507) | city not found; placed at the region's most populous place, New Orleans |
| cs1-0888 | Stafford, TN, US | region (36.16589, -86.78444) | city not found; placed at the region's most populous place, Nashville |
| cs1-0441 | Styria, AT | country (48.20849, 16.37208) | city not found; placed at the capital, Vienna |
| cs1-1418 | Sucre Province, BO | country (-19.03332, -65.26274) | city not found; placed at the capital, Sucre |
| cs1-0096 | Thoroughbred, OH, US | region (39.96118, -82.99879) | city not found; placed at the region's most populous place, Columbus |
| cs1-0019 | Trinity, CA, US | region (34.05223, -118.24368) | city not found; placed at the region's most populous place, Los Angeles |
| cs1-0520 | Upland, MI, US | region (42.33143, -83.04575) | city not found; placed at the region's most populous place, Detroit |
| cs1-0026 | Vectren, IN, US | region (39.76838, -86.15804) | city not found; placed at the region's most populous place, Indianapolis |
| cs1-1572 | Waikato, NZ | country (-41.28664, 174.77557) | city not found; placed at the capital, Wellington |
| cs1-0062 | WASHOE VALLEY, NV, US | region (36.17497, -115.13722) | city not found; placed at the region's most populous place, Las Vegas |
| cs1-2549 | Wesertal, DE | country (52.52437, 13.41053) | city not found; placed at the capital, Berlin |
| cs1-0095 | Westhill, SK, CA | region (52.13238, -106.66892) | city not found; placed at the region's most populous place, Saskatoon |
| cs1-1949 | White Township, IN, US | region (39.76838, -86.15804) | city not found; placed at the region's most populous place, Indianapolis |
| cs1-1642 | Wicomico County, DE, US | region (39.74595, -75.54659) | city not found; placed at the region's most populous place, Wilmington |
| cs1-0171, cs1-0403 | Williamson, TN, US | region (36.16589, -86.78444) | city not found; placed at the region's most populous place, Nashville |
| cs1-2409 | Wiltshire, GB | country (51.50853, -0.12574) | city not found; placed at the capital, London |
| cs1-0067 | Zollernalbkreis, DE | country (52.52437, 13.41053) | city not found; placed at the capital, Berlin |

```csv
,,AR,,,city,
,,AT,,,city,
,,BB,,,city,
,,DE,,,city,
,,ES,,,city,
,,KE,,,city,
,,MX,,,city,
,,NL,,,city,
,,TR,,,city,
,,US,,,city,
,BC,CA,,,city,
,Buenos Aires,AR,,,city,
,Cumbria,GB,,,city,
,Hualien County,TW,,,city,
,Kampong Speu,KH,,,city,
,Kyushu,JP,,,city,
,MA,US,,,city,
,NM,US,,,city,
,SCT,GB,,,city,
,SK,CA,,,city,
,TX,US,,,city,
,VT,US,,,city,
,WI,US,,,city,
Aberdeen,MI,US,,,city,
Altai,Soltonsky,RU,,,city,
Arcadia,WA,US,,,city,
Bohol,Manila,PH,,,city,
Brooke,OH,US,,,city,
Buncombe,NC,US,,,city,
Campeche,,PE,,,city,
Canterbury,,NZ,,,city,
Cascajal,Veracruz,MX,,,city,
Center Township,OH,US,,,city,
Center Township,PA,US,,,city,
Cerro Gordo,IA,US,,,city,
CHABLAIS,FRS,FR,,,city,
Chief Lake,BC,CA,,,city,
Christian,KY,US,,,city,
Contra Costa,CA,US,,,city,
Coulmer Orgères,Coulmer,FR,,,city,
Dattenhausen,Dillingen,DE,,,city,
Desert National Park,Rajasthan,IN,,,city,
Djursland,Syddjurs,DK,,,city,
Dukwi,,BW,,,city,
Enterprise,FL,US,,,city,
Erie,NY,US,,,city,
Essex,,GB,,,city,
Eurobodalla Shire,NSW,AU,,,city,
Fermanagh,,IE,,,city,
Fife,SCT,GB,,,city,
Fortis,BC,CA,,,city,
Gemfields,QLD,AU,,,city,
Hawkes Bay,,NZ,,,city,
Hopewell,NY,US,,,city,
Horrey County,SC,US,,,city,
Illerkirchberg,Baden-Württemberg,DE,,,city,
Imperial Valley,CA,US,,,city,
Irving,OH,US,,,city,
Julep,AK,US,,,city,
Kalmarsund,,SE,,,city,
Lahanton,NV,US,,,city,
Lamorinda,CA,US,,,city,
Lauderdale,AL,US,,,city,
Lebanon,SC,US,,,city,
Liberty Grove,WI,US,,,city,
Macaúba,,BR,,,city,
Malvern,KS,US,,,city,
Manawatu,,NZ,,,city,
Matyville,SC,US,,,city,
Molokai,HI,US,,,city,
Normandy,Bogota,CO,,,city,
Okanagan,BC,CA,,,city,
Ontario,,CA,,,city,
Pasco,PA,US,,,city,
Pendleton,BC,CA,,,city,
Pequea Township,MO,US,,,city,
Pernon,,FI,,,city,
Pike Township,PA,US,,,city,
Pinewood,ON,CA,,,city,
Portland,MA,US,,,city,
Santa Rosa,Buenos Aires,AR,,,city,
Seqoyah,OH,US,,,city,
South Burnett,QLD,AU,,,city,
South Strand,SC,US,,,city,
St. Martin,LA,US,,,city,
Stafford,TN,US,,,city,
Styria,,AT,,,city,
Sucre Province,,BO,,,city,
Thoroughbred,OH,US,,,city,
Trinity,CA,US,,,city,
Upland,MI,US,,,city,
Vectren,IN,US,,,city,
Waikato,,NZ,,,city,
WASHOE VALLEY,NV,US,,,city,
Wesertal,,DE,,,city,
Westhill,SK,CA,,,city,
White Township,IN,US,,,city,
Wicomico County,DE,US,,,city,
Williamson,TN,US,,,city,
Wiltshire,,GB,,,city,
Zollernalbkreis,,DE,,,city,
```

## Places to check: several matches (23 places)

The most populous match was used. If it is the wrong one, add an overrides line for the right one.

| Incidents | Place | Chosen | Other matches |
| --- | --- | --- | --- |
| cs1-0712 | Alligator Creek, QLD, AU | Alligator Creek, Queensland (pop. 1338) | Alligator Creek, Queensland (pop. 772) |
| cs1-1284 | Bel Air, MD, US | Bel Air, Maryland (pop. 10190) | Bel Air, Maryland (pop. 1258) |
| cs1-1876, cs1-2411 | Centerville, IA, US | Centerville, Iowa (pop. 5745) | Centerville, Iowa (pop. 5372) |
| cs1-0882 | Donnington, ENG, GB | Donnington, England (pop. 4477) | Donnington, England (pop. 0) |
| cs1-2073, cs1-2255 | Fukushima, JP | Fukushima, Fukushima (pop. 294237) | Fukushima, Hokkaido (pop. 4390) |
| cs1-2023 | Hofheim, DE | Hofheim am Taunus, Hesse (pop. 37750) | Hofheim in Unterfranken, Bavaria (pop. 5199) |
| cs1-0858 | Lakeview, MI, US | Lakeview, Michigan (pop. 1115) | Lakeview, Michigan (pop. 1010) |
| cs1-2140 | Linden, Westerwaldkreis, DE | Linden, Lower Saxony (pop. 38284) | Linden, Rheinland-Pfalz (pop. 1230); Linden, Schleswig-Holstein (pop. 859); Linden, Rheinland-Pfalz (pop. 159) |
| cs1-2122 | Mayfield, OH, US | Mayfield, Ohio (pop. 3403) | Mayfield, Ohio (pop. 3294) |
| cs1-1849, cs1-2215 | Middletown, PA, US | Middletown, Pennsylvania (pop. 9117) | Middletown, Pennsylvania (pop. 7441) |
| cs1-1815, cs1-1901, cs1-2314 | Mountain View, CA, US | Mountain View, California (pop. 80435) | Mountain View, California (pop. 2372) |
| cs1-0646 | Mt Vernon, IN, US | Mount Vernon, Indiana (pop. 7208) | Mount Vernon, Indiana (pop. 6550) |
| cs1-1700 | Oakwood, OH, US | Oakwood, Ohio (pop. 9052) | Oakwood, Ohio (pop. 3681); Oakwood, Ohio (pop. 588) |
| cs1-2041 | Pleasant Hill, IL, US | Pleasant Hill, Illinois (pop. 989) | Pleasant Hill, Illinois (pop. 941) |
| cs1-0604 | Reno, TX, US | Reno, Texas (pop. 3281) | Reno, Texas (pop. 2720) |
| cs1-0440 | Rochester, US | Rochester, New York (pop. 209802) | Rochester, Minnesota (pop. 112225); Rochester, New Hampshire (pop. 30038); Rochester, Michigan (pop. 12993); Rochester, Indiana (pop. 6065) |
| cs1-1937 | Rome, WI, US | Rome, Wisconsin (pop. 2697) | Rome, Wisconsin (pop. 689) |
| cs1-0370 | Rose Hill, VA, US | Rose Hill, Virginia (pop. 20226) | Rose Hill, Virginia (pop. 799) |
| cs1-0807 | Senden, DE | Senden, Bavaria (pop. 22275) | Senden, North Rhine-Westphalia (pop. 20363) |
| cs1-1817 | Shimonoseki, Yamaguchi Prefecture, JP | Shimonoseki, Yamaguchi (pop. 265684) | Shimonoseki, Yamaguchi (pop. 0) |
| cs1-0196 | Stratford, CA | Stratford, Ontario (pop. 31465) | Stratford, Prince Edward Island (pop. 10927); Stratford, Quebec (pop. 1036) |
| cs1-0695 | Westwood, CA, US | Westwood, California (pop. 2019) | Westwood, California (pop. 1647) |
| cs1-2545 | Whitehall, PA, US | Whitehall Township, Pennsylvania (pop. 24896) | Whitehall, Pennsylvania (pop. 13834) |

## Problems in the archive (40)

| Row | Field | Problem | Title | Place |
| ---: | --- | --- | --- | --- |
| 8 | city | no city in the archive | Rogue slug blamed for Japanese railway chaos | Kyushu, JP |
| 114 | city | no city in the archive | Burning bird falls from railway power line then torches field in Germany | DE |
| 128 | region | "MH" is not a region of US; could be US/MN | SQUIRREL CAUSES SUNDAY POWER OUTAGE | Hibbing, MN, US |
| 130 | city | no city in the archive | Power has been restored in the North Hwy/Thibeault Terrace area. The cause was likely animal contact. Power was restored at 8:30 am.. | BC, CA |
| 138 | region | "BC" is not a region of US; could be CA/BC | Crews will be heading to an outage affecting 11,000 customers in the | Canoe, BC, CA |
| 144 | region | "NB" is not a region of US; could be CA/NB or US/NE | Two squirrels were the cause of an outage this morning in Richardson County. All power is restored. May they Rest In Peace | Falls City, NE, US |
| 147 | region | "PN" is not a region of US; could be US/PA | Squirrel blamed for power outage that affected Hermitage, Sharon | Hermitage, PA, US |
| 150 | city | no city in the archive | The cause was, unfortunately, a small animal in the substation | TX, US |
| 167 | url | no link in the archive | All Capital region elec customers have been restored from earlier this morning. A squirrel was the cause of the outage | Lexington, MA, US |
| 169 | city | no city in the archive | Area outage in Reading on Hillside RD, Longfellow Rd, Weston Rd, Parkview Squirrel got into the transformer we are on scene ETR: 30 min | US |
| 177 | city | no city in the archive | We are still on site making repairs to damaged caused by an animal coming in contact with electrical equipment | MA, US |
| 218 | city | no city in the archive | Pigeon puts streets in Friesland in darkness | NL |
| 219 | city | no city in the archive | Squirrel Causes Power Outage | WI, US |
| 636 | city | no city in the archive | Geese cause power cut in Rousay | SCT, GB |
| 705 | city | no city in the archive | Endangered Elephant in Cambodia Electrocuted by Power Pole | Kampong Speu, KH |
| 762 | url | repaired a malformed link "https:/twitter.com/matternst34/status/826192079554543618" | A squirrel is the cause for power outage throughout most of Western Wilson county. | Floresville, TX, US |
| 827 | url | the archive's link is not a link: "What was to blame for powercut to 18,000 properties in Winchester?" | What was to blame for powercut to 18,000 properties in Winchester? | Winchester, GB |
| 868 | url | the archive's link is not a link: "Meeting Watch: Floresville Electric Light & Power System (FELPS)" | Meeting Watch: Floresville Electric Light & Power System (FELPS) | Stockdale, TX, US |
| 1022 | region | "MN" is not a region of CA; could be CA/MB or US/MN | Beavers chop down tree, cause power outage in central Manitoba | Beaver Creek, MB, CA |
| 1074 | city | no city in the archive | Monkey Intrusion Causes Outage at Air Force Base in Taiwan | Hualien County, TW |
| 1075 | region | "MN" is not a region of CA; could be CA/MB or US/MN | A squirrel making contact with a transformer. | West St. Paul, MB, CA |
| 1087 | city | no city in the archive | Kenya nationwide blackout caused by rogue monkey | KE |
| 1300 | city | no city in the archive | Cause: Wildlife felled tree onto line | SK, CA |
| 1324 | city | no city in the archive | Crews Dispatched dead squirrel. | SK, CA |
| 1405 | city | no city in the archive | Cause: Birds/Substation. | SK, CA |
| 1409 | city | no city in the archive | A pigeon caused blackout | AR |
| 1525 | region | "SK" is not a region of US; could be CA/SK | Power outage hits Regina, again | Regina, SK, CA |
| 1735 | region | "NB" is not a region of US; could be CA/NB or US/NE | Bird blamed for power outage in Fredericton | Fredericton, NB, CA |
| 1777 | region | "ON" is not a region of US; could be CA/ON | Stratford power outage caused by squirrel, says Festival Hydro official | Stratford, ON, CA |
| 1786 | url | the archive's link is not a link: "Y" | A squirrel got into some equipment and cut power | Champaign County, OH, US |
| 2038 | city | no city in the archive | Turkish elections power blackout culprit found: A cat | TR |
| 2052 | city | no city in the archive | A pigeon would be the cause of a fire in a building | MX |
| 2226 | city | no city in the archive | A pigeon caused a blackout of almost 2 hours | Buenos Aires, AR |
| 2362 | city | no city in the archive | Ticket | VT, US |
| 2411 | region | "IO" is not a region of US; could be US/IA | CENTERVILLE EXPLOSION: Squirrel blamed for massive blast that destroyed a home and injured several firefighters | Centerville, IA, US |
| 2436 | city | no city in the archive | FLYING GEESE CUT POWER TO 1,000 CUMBRIAN HOMES | Cumbria, GB |
| 2438 | city | no city in the archive | Marten puts 20,000 households without power | AT |
| 2506 | city | no city in the archive | Monkey shuts down island for seven hours | BB |
| 2511 | city | no city in the archive | Power outages caused by storks may be reduced in the light bill | ES |
| 2544 | city | no city in the archive | US West phone customers report outages | NM, US |

## Counts (published incidents)

### By animal

| | Incidents |
| --- | ---: |
| Squirrel | 1257 |
| Bird | 651 |
| Unidentified animal | 198 |
| Snake | 116 |
| Raccoon | 115 |
| Rat | 54 |
| Marten | 26 |
| Cat | 24 |
| Beaver | 20 |
| Possum | 16 |
| Jellyfish | 13 |
| Monkey | 12 |
| Bat | 8 |
| Bobcat | 5 |
| Mouse | 5 |
| Rodent | 5 |
| Slug | 5 |
| Elephant | 4 |
| Gopher | 4 |
| Frog | 3 |
| Lizard | 3 |
| Bear | 2 |
| Cow | 2 |
| Deer | 2 |
| Fox | 2 |
| Leopard | 2 |
| Marmot | 2 |
| Baboon | 1 |
| Badger | 1 |
| Caterpillar | 1 |
| Iguana | 1 |
| Insects | 1 |
| Kangaroo | 1 |
| Microbes | 1 |
| Mongoose | 1 |
| Moose | 1 |
| Mountain lion | 1 |
| Octopus | 1 |
| Shark | 1 |
| Tiger | 1 |
| Weasel | 1 |

### By country

| | Incidents |
| --- | ---: |
| United States | 1999 |
| Canada | 190 |
| Germany | 64 |
| Australia | 57 |
| United Kingdom | 51 |
| New Zealand | 33 |
| India | 20 |
| France | 16 |
| Switzerland | 16 |
| Argentina | 9 |
| Ireland | 9 |
| Mexico | 8 |
| Netherlands | 8 |
| Finland | 7 |
| Japan | 7 |
| Brazil | 6 |
| Sweden | 6 |
| Guam | 5 |
| Philippines | 5 |
| Austria | 4 |
| Taiwan | 4 |
| Peru | 3 |
| South Africa | 3 |
| Spain | 3 |
| Thailand | 3 |
| Zambia | 3 |
| Colombia | 2 |
| Israel | 2 |
| Puerto Rico | 2 |
| Albania | 1 |
| Barbados | 1 |
| Belgium | 1 |
| Bolivia | 1 |
| Botswana | 1 |
| Cambodia | 1 |
| Chile | 1 |
| China | 1 |
| Denmark | 1 |
| Indonesia | 1 |
| Italy | 1 |
| Kenya | 1 |
| Kuwait | 1 |
| Liechtenstein | 1 |
| Morocco | 1 |
| Nigeria | 1 |
| Panama | 1 |
| Portugal | 1 |
| Russia | 1 |
| South Korea | 1 |
| Sri Lanka | 1 |
| Trinidad and Tobago | 1 |
| Turkey | 1 |
| Vietnam | 1 |
| Zimbabwe | 1 |

### By year

| | Incidents |
| --- | ---: |
| 1937 | 1 |
| 1981 | 1 |
| 1983 | 1 |
| 1984 | 2 |
| 1987 | 4 |
| 1989 | 3 |
| 1990 | 1 |
| 1991 | 2 |
| 1992 | 2 |
| 1994 | 2 |
| 1995 | 2 |
| 1996 | 4 |
| 1997 | 1 |
| 1998 | 3 |
| 1999 | 4 |
| 2000 | 7 |
| 2001 | 1 |
| 2002 | 2 |
| 2003 | 3 |
| 2004 | 8 |
| 2005 | 9 |
| 2006 | 12 |
| 2007 | 16 |
| 2008 | 26 |
| 2009 | 25 |
| 2010 | 34 |
| 2011 | 58 |
| 2012 | 78 |
| 2013 | 227 |
| 2014 | 359 |
| 2015 | 432 |
| 2016 | 450 |
| 2017 | 548 |
| 2018 | 222 |
| 2019 | 17 |
| 2020 | 3 |

### By precision

| | Incidents |
| --- | ---: |
| city | 2444 |
| region | 93 |
| country | 33 |
