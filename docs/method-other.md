# Method: other entries, rounding and equivalents

## Other Entries

Anything that is not AI use or a flight goes in the other-entries file: hotel nights, ground travel, shipping, events, office electricity, purchased equipment. Each entry gives a date and a category, and either

- `kg_co2e`, a number or `{ "low", "central", "high" }`, or
- `quantity` and `kg_co2e_per_unit`, the factor as a number or `{ "low", "central", "high" }`.

Each category becomes its own source in the report, named as you write it. Record where each factor comes from in `factor_source`; the report does not publish it, but the file is where a reader of your methods will look. The package includes no factors for these categories: choose them for your country and year, for example from the [DESNZ conversion factors](https://www.gov.uk/government/publications/greenhouse-gas-reporting-conversion-factors-2026) or the [US EPA emission factors hub](https://www.epa.gov/climateleadership/ghg-emission-factors-hub).

An entry dated after the report date is left out until the report date reaches the date of the entry.

An entry can have a negative value, for example a credit. The report counts every month with a value other than 0, of either sign. On the report page, a negative value is a bar to the left of a zero line, and the month table lists each month in which a source shows a value other than 0. A total of 0 shows with the same decimals as in the text report. A category with only negative entries is its own line, and the Total is the sum of all lines. Activity factors and sources of your own can also be negative and count the same way. A month with a value of 1e-9 kg or less, such as the leftover of 0.1 + 0.2 - 0.3, counts as 0.

## Rounding

A report shows each source's grand total rounded once, to two decimals below 10 kg, one decimal below 100 kg, and whole kilograms from 100 kg. The report then rounds the years with largest-remainder rounding, so that the shown years add up to the shown total. It rounds the months of each year in the same way, so that they add up to the shown year. Plain rounding does not do this: three years of 6,332.61, 1,583.15 and 1,604.71 kg show 6,333 + 1,583 + 1,605 = 9,521 when rounded one by one, against a total of 9,520.

The number of decimals comes from the size of the rounded total. A total of 9.996 kg shows as 10.0 kg, so its years have one decimal.

The AI use sentence on the report page gives the four parts of the AI figure as whole percents. The percents come from the unrounded parts and add up to 100, by the same largest-remainder rounding. A part above zero that this rounding gives 0% reads "less than 1%", so a part near half a percent can read 1% in one report and "less than 1%" in another. The AI electricity figure in kWh has 3 decimals below 10 kWh, 1 decimal below 100 kWh and none from 100 kWh. The size is the size after rounding, so 99.95 kWh shows as 100 kWh. Below 0.01 kWh the figure has two significant figures, so one request of 500 output tokens of Claude Opus 5.5 shows as about 0.00033 kWh. Both ends of its range have the decimals of the central figure. The kg CO2e line that `collect` prints uses the same decimals rule, so that request shows as about 0.00017 kg CO2e. The published `info.ai_use.kwh` values have the same decimals. The size rule uses the absolute value of the rounded figure, so a negative figure has the same decimals as a positive figure of the same size. From 100 kWh the published `info.ai_use.kwh` is a whole number, while the published electricity kg keeps its own decimals, so kWh times the grid factor can differ slightly from the published kg.

The total of a month, a year or the full report period is the sum of its shown parts. A total of several sources is shown with at most the decimals of its sources, so the shown parts can differ from it by rounding. The JSON keeps the sum of the shown source figures, to 2 decimals: a year of 0.49 kg and 100 kg is 100.49 in the JSON and shows as 100 kg. Figures are rounded half away from zero. Before a figure is rounded, it is rounded to 12 significant figures. This removes the small errors of binary arithmetic in a sum, so entries of 0.1 kg and 99.85 kg give 99.95 kg, which shows as 100 kg. A figure with more than 12 significant figures can round differently: 99.94999999999 kg shows as 100 kg, and a figure of 10 billion kg (10 million tonnes) or more can be off by 1 kg. This step does not remove a larger error, such as that of 128.003 kg minus 127.998 kg, which shows as 0.00 kg. Each range is rounded to the places of its total, and its low end is never above the total nor its high end below it.

Rounding also protects travel details. The flight factor per passenger-km is published, so an unrounded monthly air travel figure would give the distance flown and a good guess at the destination. See [privacy.md](privacy.md).

## Equivalents

A report states the total as miles driven by an average gasoline passenger car, with km also given. It also states the number of months in which one average person in the world emits that quantity of CO₂, or the number of days when the period is less than a month. Both values are rounded to two significant figures. An equivalent below 1 of its unit is left out.

| Factor | Value | Source |
|---|---|---|
| Average gasoline passenger vehicle (CO₂, CH₄ and N₂O) | 3.93 × 10⁻⁴ metric tons CO₂e per mile (22.8 miles per gallon, 2022 US fleet) | [US EPA, Greenhouse Gas Equivalencies Calculator, calculations and references](https://www.epa.gov/energy/greenhouse-gas-equivalencies-calculator-calculations-and-references), page updated 4 August 2026 |
| World average CO₂ from fossil fuels and industry per person, 2025 (CO₂ only) | 4.737 metric tons CO₂ per person per year | [Global Carbon Budget (2026), via Our World in Data](https://ourworldindata.org/grapher/co-emissions-per-capita), data updated 10 November 2026 |

The person factor counts CO₂ only while the total is CO₂e, so the months are approximate. Set `"equivalents": false` in `emissions-tracker.json` to leave the sentence out. To update a factor, change `src/report/equivalents.mjs`, check the value on its page, and update this table and `test/report.test.mjs`.
