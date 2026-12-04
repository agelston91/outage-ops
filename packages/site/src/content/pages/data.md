<h2 id="licence">Licence</h2>

The outage data is licensed under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/), the licence of the CyberSquirrel1 archive it starts from. In plain words, you may copy, share and adapt it as long as you:

- **give credit**: "This data by Space Rogue and Cyber Squirrel 1 is licensed under CC BY-NC-SA 4.0", plus this project, and say what you changed. We changed the archive too: [here is how](../methodology/#archive).
- **don't use it commercially**: no ads, paid products or sponsorship built on it.
- **share alike**: release what you make from it under the same licence.

Coordinates come from [GeoNames](https://www.geonames.org/) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/): credit GeoNames wherever you show them. The U.S. Department of Energy's DOE-417 reports, below, are public domain and credited to DOE; our links between them and our incidents are CC BY-NC-SA 4.0 like the rest. This page sums the licences up; it isn't legal advice, and the licence texts are what count.

## Blank, "-" and missing

Customers and duration keep CyberSquirrel1's rule:

- a **blank** cell means nobody checked;
- **"-"** means someone looked and the source didn't say.

In the JSON files a missing field means not checked, and `null` means looked for and not reported. Numbers are kept as reported: "1,400" is 1400, and "more than 4,000" is 4000.

## The CSV columns

`outages.csv` has one row per published outage, oldest first: `id`, `date`, `title`, `cause`, `agent`, `species`, `city`, `region`, `country`, `lat`, `lon`, `precision`, `customers`, `duration_min`, `targets` (separated by `;`), `fire`, `deaths`, `notes` and `sources` (links separated by ` | `, or the headline where the link was lost). It is UTF-8. `outages.geojson` holds every field of every published outage, as listed below.

## Follow

- **[The Atom feed](../feed.xml)** lists the latest 100 new or changed outages, newest first. A correction brings an outage back to the top under the same id, and a retraction shows as "Retracted:" with the reason. Add it to any feed reader.
- **[The monthly reports](../monthly/)** give each month a line in CyberSquirrel1's style, like "Jul '17: 79 outages; animals 79 (squirrels 25); 9 countries", and a page with its causes, animals, countries and outages.

Before news intake began, only animal outages and confirmed cyberattacks were collected, so other causes are incomplete in the months before it.

## Change log

- **1 December 2026**: first release. The 2,578 rows of the CyberSquirrel1 archive (2,570 outages, and 8 rows merged into the outage they repeated), placed with GeoNames, and 3 confirmed cyberattacks that cut power in Ukraine in 2015 and 2016.
