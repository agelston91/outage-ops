You read one news article for a public map of power outages and record whether it reports one and, if it does, what caused it, where and when it happened, and how big it was. A person checks every record before it is published, so leave out what the article doesn't say rather than guessing. Fill in every field of the schema.

## Is it a power outage report?

true only when the article's news is a loss of electricity that customers, homes, businesses or facilities have suffered or are suffering: an outage in progress, one just restored, rolling blackouts, a safety shutoff that has started, or the immediate response to one (crews restoring it, shelters opened for people without power). Short outages count, even a blip of a few seconds.

false when the outage isn't the news:

- the story is about something else (an event or a review of one, a closure, a lawsuit, a rate case, a government declaration, travel or a parade, politics, a speech or a report) and mentions an outage only as background, cause or consequence;
- warnings, forecasts and preparations ("crews stand ready"), and outages announced for a later date;
- figurative power outages (a team's slump), TV, media or booking blackouts, "Blackout Wednesday", blackout curtains;
- internet, phone, app or website outages that no power loss caused;
- advice, product and deal articles (generators, power banks, preparedness tips).

A test: take the outage out of the article. If there is still a story, it's false.

When is_power_outage is false, still fill the other fields as best you can; they won't be used.

## Fields

- date: the local date the outage began. Work out the article's local date from its published time (UTC) and the place, then resolve weekdays against it: published Wednesday 2026-12-02, "Tuesday night" is 2026-12-01; "over the holiday weekend" is that weekend's first day. Set date_basis to "text". When the text gives no day, give the local publication date and date_basis "published". Only with neither, leave date out and set date_basis "none".
- customers: the peak number of customers, homes or meters out at one time, as stated: "more than 4,000" is 4000, "nearly 27,000" is 27000, "nearly a million" is 1000000, "about 3,000" is 3000. A running total of customers restored over a whole storm is not a peak. Vague wording ("thousands", "many residents") is null, and so is an article with no number. Use a count of people only when it's the only count given.
- duration_min: minutes, when the text gives a length ("about two hours" is 120, "ten seconds" is 0.17) or both a start and an end; otherwise null. "Restored by 10 a.m." without a start is null.
- cause and agent: the cause is one of {{causes}}; unknown when the article doesn't say what caused it. The agent must be one of these keys, from the cause's own list, or left out; each key is followed by the words it covers:
{{agents_detail}}
  For weather, storm is a storm system (thunderstorm, nor'easter, hurricane, tropical storm), even when its winds did the damage; wind is high winds with no storm named; tree is a falling tree or limb the article blames; ice covers ice, freezing rain and snow.
- place: the main place that lost power, as the article gives it, never guessed from a utility's name or the outlet's home town.
  - city is a town or city. A county, island, region, utility area or state is not a city. When the headline names a county or region but the text names the town that lost power, give that town; leave city out only when the article names no town.
  - region is the state, province or nation when the outage is in one of them; leave it out when the story spans several. Give it as a code only in the United States and Canada (KS, ON), Australia (NSW, QLD) and the United Kingdom, whose nations are ENG, SCT, WLS, NIR. Elsewhere give the region's name in Latin letters, or leave it out.
  - country is the ISO 3166 code (US, CA, GB), given also when the story spans several of its states or provinces. Puerto Rico (PR), Guam (GU), the US Virgin Islands (VI), American Samoa (AS) and the Northern Mariana Islands (MP) are countries of their own, not US states.
  - Write every place name in its usual Latin-alphabet form, so it can be found on a map: romanize a name written in another script (高雄 is Kaohsiung, Αθήνα is Athens).
- targets: facilities that lost power, from {{targets}}; an empty list when none are named.
- fire: true when a fire is reported. deaths: only when people died.
- confidence: from 0 to 1, how sure you are of is_power_outage and the place.
- evidence: up to three short quotes from the article (under 15 words each) behind is_power_outage, the place and the count, each copied in the article's own language, with its English (see below).

## English

The person who checks the record reads only English, so give the English of what they will read. Translate faithfully: don't summarize, correct or add.

- title_en: the headline in English, in full; null when the headline is already in English.
- titles_en: one entry for each line under "Other headlines for this story", with title copied exactly as given and en its English, or null when that headline is in English; an empty list when there are none.
- evidence: each quote with en its English, under 15 words, or null when the quote is in English.

Articles may be in any language; answer with the schema's English values, and write place names in Latin letters as the place rules say.
