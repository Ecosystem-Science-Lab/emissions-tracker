# Method: air travel

## Calculation

- **Distance**: great circle between the two airports, from `factors/airports.json`. A leg can give `distance_km` instead, for a route whose distance the package cannot calculate from the table.
- **Factors**: UK DESNZ 2026 greenhouse gas conversion factors for company reporting, "International, to/from non-UK" flights, by cabin class, in kg CO₂e per passenger-km (`factors/flights-desnz-2026.json`).
- **Central**: with RF (DESNZ's indicative multiplier for non-CO₂ effects: contrails, water vapour, NOx) plus well-to-tank (extraction, refining and transport of the fuel). This is DESNZ's recommended basis for reporting flights.
- **Low**: without RF, plus well-to-tank.
- **High**: the same as central. No higher published multiplier is applied.
- **Travellers**: the leg's passenger-km is the distance times the trip's `travellers`.

| Cabin | With RF | Without RF | Well-to-tank |
|---|---|---|---|
| economy | 0.10916 | 0.06449 | 0.01656 |
| premium_economy | 0.17465 | 0.10318 | 0.02649 |
| business | 0.31656 | 0.18701 | 0.04802 |
| first | 0.43663 | 0.25794 | 0.06623 |

DESNZ's factors already include an 8% uplift on great circle distance for indirect routes and delays (methodology paper, sections 8.37 and 8.38), so no uplift is added.

For economy, the central factor is 0.10916 + 0.01656 = 0.12572 kg CO₂e per passenger-km, and the low factor 0.06449 + 0.01656 = 0.08105.

## Dates

Each leg counts in the calendar month of its own date, so a trip that leaves in May and returns in June counts in both months. A leg dated after the report date has not produced emissions yet and is left out until the report date reaches the date of the leg. Enter a trip after it has been taken: a leg entered ahead of time appears on the day of the flight, which tells anyone who compares the page from day to day when you flew.

## Airports

`factors/airports.json` lists about 4,000 airports: those with an IATA code and scheduled passenger service, from [OurAirports](https://ourairports.com/data/) (public domain). Rebuild it with `npm run airports:update`. Add an airport that is missing (an airstrip, a private field) under `airports` in your travel file.

## Not Counted

This method does not count ground travel to and from airports, hotel nights, or rental and field vehicles. Enter them in the other-entries file with a factor you choose ([method-other.md](method-other.md)). Use the `left_out` field of a trip to list the activities that its estimate excludes.

Removals that your work helps cause are not subtracted from the emissions.

## Sources

- UK Department for Energy Security and Net Zero. [Greenhouse gas reporting: conversion factors 2026](https://www.gov.uk/government/publications/greenhouse-gas-reporting-conversion-factors-2026). Flat format, business travel: air, and well-to-tank: business travel, air.
- OurAirports. [Open data downloads](https://ourairports.com/data/).
