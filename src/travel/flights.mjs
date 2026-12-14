// Flight emissions from a travel file (docs/method-travel.md).
//
// File: { "trips": [ { "id", "purpose", "travellers", "legs": [ { "date", "from", "to", "cabin" } ] } ],
//           "airports": { "XXX": { "name", "country", "lat", "lon" } } }
// A leg gives two IATA codes, or `distance_km` for a route the airport table cannot measure.
// `airports` in the file is optional and adds to or replaces entries of factors/airports.json.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dayOf } from "../util/dates.mjs";
import { readJson } from "../util/files.mjs";

const FACTORS_DIR = new URL("../../factors/", import.meta.url);
const rad = (d) => (d * Math.PI) / 180;
const zero = () => ({ low: 0, central: 0, high: 0 });
const plus = (a, b) => ({ low: a.low + b.low, central: a.central + b.central, high: a.high + b.high });

/** The flight factors and airport table, from the package or from the given files. */
export async function loadFlightFactors({ flightFactors = null, airports = null } = {}) {
  const read = async (p, name) => {
    const file = p ?? fileURLToPath(new URL(name, FACTORS_DIR));
    await readFile(file); // throws the system error (ENOENT and others) for a file that cannot be read
    return readJson(file, undefined, { strict: true });
  };
  const f = await read(flightFactors, "flights-desnz-2026.json");
  const a = await read(airports, "airports.json");
  return { ...f, airports: a.airports ?? a, countries: a.countries ?? {} };
}

/** Factors with the travel file's own airports added. */
const withOwnAirports = (factors, travel) =>
  travel?.airports ? { ...factors, airports: { ...factors.airports, ...travel.airports } } : factors;

/** Great circle distance in km between two airports. */
export function greatCircleKm(from, to, factors) {
  const a = factors.airports[from];
  const b = factors.airports[to];
  if (!a || !b) throw new Error(`Unknown airport ${!a ? from : to}: add it under "airports" in the travel file, or give the leg a distance_km`);
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 2 * factors.earth_radius_km * Math.asin(Math.sqrt(h));
}

/** Passenger-km and kg CO2e (low, central, high) for one leg. */
export function legKg(leg, travellers, factors) {
  const f = factors.classes[leg.cabin || "economy"];
  if (!f) throw new Error(`Unknown cabin "${leg.cabin}". Use one of: ${Object.keys(factors.classes).join(", ")}`);
  const km = Number.isFinite(leg.distance_km) ? leg.distance_km : greatCircleKm(leg.from, leg.to, factors);
  const pkm = km * travellers;
  const central = pkm * (f.with_rf + f.wtt);
  return { pkm, kg: { low: pkm * (f.without_rf + f.wtt), central, high: central } };
}

const isCounted = (leg, today) => {
  const day = dayOf(String(leg.date));
  return day !== null && day <= today;
};

/**
 * Air travel by calendar month: `{ "YYYY-MM": { low, central, high } }`. Each leg counts in the
 * month of its own date, so a trip that leaves in May and returns in June counts in both. A leg
 * dated after `today` ("YYYY-MM-DD") has not produced emissions yet and is left out.
 */
export function travelByMonth(travel, factors, today = "9999-12-31") {
  const fx = withOwnAirports(factors, travel);
  const out = {};
  for (const trip of travel?.trips ?? []) {
    for (const leg of trip.legs ?? []) {
      if (!isCounted(leg, today)) continue;
      const month = String(leg.date).slice(0, 7);
      out[month] = plus(out[month] ?? zero(), legKg(leg, trip.travellers ?? 1, fx).kg);
    }
  }
  return out;
}

/**
 * Totals and one line per trip, for the owner of the travel file. The lines name countries and months;
 * publish them only if you want to show where and when you travel (docs/privacy.md).
 */
export function summarizeTravel(travel, factors, today = "9999-12-31") {
  const fx = withOwnAirports(factors, travel);
  const total = { flights: 0, pkm: 0, kg_co2e: zero() };
  const trips = [];
  for (const t of travel?.trips ?? []) {
    const travellers = t.travellers ?? 1;
    const trip = { id: t.id, purpose: t.purpose ?? null, month: null, countries: [], flights: 0, pkm: 0, kg_co2e: zero() };
    for (const leg of t.legs ?? []) {
      if (!isCounted(leg, today)) continue;
      const { pkm, kg } = legKg(leg, travellers, fx);
      for (const r of [trip, total]) {
        r.flights += travellers;
        r.pkm += pkm;
        r.kg_co2e = plus(r.kg_co2e, kg);
      }
      trip.month ??= String(leg.date).slice(0, 7);
      for (const code of [leg.from, leg.to]) {
        const country = fx.airports[code]?.country;
        if (!country) continue;
        const name = fx.countries?.[country] ?? country;
        if (!trip.countries.includes(name)) trip.countries.push(name);
      }
    }
    if (trip.flights) trips.push(trip);
  }
  trips.sort((a, b) => String(b.month).localeCompare(String(a.month)));
  return { factors_version: factors.version, total, trips };
}
