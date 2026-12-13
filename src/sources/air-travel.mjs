// Source: flights, from a travel ledger (docs/method-travel.md).
//
// Options: ledger (default "data/travel.json"), flightFactors, airports (copies of the factor
//          files), label, key.
import { loadFlightFactors, summarizeTravel, travelByMonth } from "../travel/flights.mjs";
import { readJson } from "../util/files.mjs";

export default {
  name: "air-travel",
  async load({ options, resolve, today }) {
    const ledger = await readJson(resolve(options.ledger ?? "data/travel.json"), { trips: [] });
    const factors = await loadFlightFactors({ flightFactors: resolve(options.flightFactors), airports: resolve(options.airports) });
    return [
      {
        key: options.key ?? "air_travel",
        label: options.label ?? "Air travel",
        months: travelByMonth(ledger, factors, today),
        factors: { flights: factors.version },
        details: summarizeTravel(ledger, factors, today),
      },
    ];
  },
};
