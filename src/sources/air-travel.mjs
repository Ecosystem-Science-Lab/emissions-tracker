// Source: flights, from a travel file (docs/method-travel.md).
//
// Options: file (default "data/travel.json"), flightFactors, airports (copies of the factor
//          files), label, key.
import { loadFlightFactors, summarizeTravel, travelByMonth } from "../travel/flights.mjs";
import { dayOf } from "../util/dates.mjs";
import { readJson } from "../util/files.mjs";
import { MISSING, missingFileNote, undatedNote } from "./file-notes.mjs";
import { checkPath, sourceIn } from "./path-options.mjs";

export default {
  name: "air-travel",
  options: ["file", "flightFactors", "airports"],
  async load({ options, resolve, today, config }) {
    const source = sourceIn("air-travel", config);
    for (const name of ["file", "flightFactors", "airports"]) checkPath(options, name, "file", source, name === "file" ? { none: false } : undefined);
    const file = resolve(options.file ?? "data/travel.json");
    const read = await readJson(file, { missing: MISSING });
    const travel = read === MISSING || read === null ? { trips: [] } : read;
    const undated = (travel.trips ?? []).flatMap((trip) => trip.legs ?? []).filter((leg) => dayOf(String(leg.date)) === null).length;
    const notes = [read === MISSING && options.file ? missingFileNote(options.file, file) : null, undatedNote("undated_legs", undated, ["flight leg", "flight legs"], options.file ?? "data/travel.json", file)].filter(Boolean);
    const factors = await loadFlightFactors({ flightFactors: resolve(options.flightFactors), airports: resolve(options.airports) });
    return [
      {
        key: options.key ?? "air_travel",
        label: options.label ?? "Air travel",
        months: travelByMonth(travel, factors, today),
        factors: { flights: factors.version },
        details: summarizeTravel(travel, factors, today),
        notes,
      },
    ];
  },
};
