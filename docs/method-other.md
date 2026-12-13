**Method: other entries, rounding and equivalents**

# Other Entries

Anything that is not AI use or a flight goes in the other-entries ledger: hotel nights, ground travel, shipping, events, office electricity, purchased equipment. Each entry gives a date and a category, and either

- `kg_co2e`, a number or `{ "low", "central", "high" }`, or
- `quantity` and `kg_co2e_per_unit`, the factor as a number or `{ "low", "central", "high" }`.

Each category becomes its own source in the report, named as you write it. Record where each factor comes from in `factor_source`; the report does not publish it, but the ledger is where a reader of your methods will look. The package ships no factors for these categories: choose them for your country and year, for example from the [DESNZ conversion factors](https://www.gov.uk/government/publications/greenhouse-gas-reporting-conversion-factors-2026) or the [US EPA emission factors hub](https://www.epa.gov/climateleadership/ghg-emission-factors-hub).

An entry dated after the report date is left out until its date arrives.

# Rounding

A report shows each source's grand total rounded once, to two decimals below 10 kg, one decimal below 100 kg, and whole kilograms from 100 kg. Years are then rounded with largest-remainder rounding so that the shown years add up to the shown total, and the months of each year so that they add up to the shown year. Plain rounding does not do this: three years of 6,332.61, 1,583.15 and 1,604.71 kg show 6,333 + 1,583 + 1,605 = 9,521 when rounded one by one, against a total of 9,520.

The total of a month, a year or everything is the sum of its shown parts. Each range is rounded to the places of its total, and its low end is never above the total nor its high end below it.

The rounding has a second purpose. The flight factor per passenger-km is published, so an unrounded monthly figure of air travel gives the distance flown, and with it a good guess at the destination. Rounded figures do not. See [privacy.md](privacy.md).

# Equivalents

A report states the total as miles driven by an average gasoline passenger car (with km) and as the CO₂ one average person in the world emits in that many months (or days, under a month), rounded to two significant figures. An equivalent below 1 of its unit is left out.

| Factor | Value | Source |
|---|---|---|
| Average gasoline passenger vehicle (CO₂, CH₄ and N₂O) | 3.93 × 10⁻⁴ metric tons CO₂e per mile (22.8 miles per gallon, 2022 US fleet) | [US EPA, Greenhouse Gas Equivalencies Calculator, calculations and references](https://www.epa.gov/energy/greenhouse-gas-equivalencies-calculator-calculations-and-references), page updated 4 August 2026 |
| World average CO₂ from fossil fuels and industry per person, 2025 (CO₂ only) | 4.737 metric tons CO₂ per person per year | [Global Carbon Budget (2026), via Our World in Data](https://ourworldindata.org/grapher/co-emissions-per-capita), data updated 10 November 2026 |

The person factor counts CO₂ only while the total is CO₂e, so the months are approximate. Set `"equivalents": false` in `emissions-ledger.json` to leave the sentence out. To update a factor, change `src/report/equivalents.mjs`, check the value on its page, and update this table and `test/report.test.mjs`.
