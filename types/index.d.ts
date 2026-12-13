// Type declarations for the public API of emissions-tracker.

export type Range = { low: number; central: number; high: number };
export type MonthMap = Record<string, Range>;

/** One model request. Token fields: `input` is fresh input, `output` includes thinking tokens. */
export interface Call {
  id: string;
  request_id: string | null;
  ts: string | null;
  model: string;
  session: string | null;
  agent: string | null;
  tool?: string;
  source?: string;
  input: number;
  cache_write: number;
  cache_write_1h: number;
  cache_read: number;
  output: number;
  thinking: number;
  web_search: number;
  web_fetch: number;
  geo: string | null;
  unlogged?: boolean;
  keyless?: boolean;
  collected_at?: string | null;
}

export interface UseRow {
  calls: number; input: number; cache_write: number; cache_read: number; output: number;
  web_search: number; web_fetch: number; tokens: number; kwh: Range; kg_co2e: Range;
}

export interface AiSummary {
  factors_version: string;
  grid_kg_co2e_per_kwh: number;
  first_call: string | null;
  last_call: string | null;
  shortfall_records: number;
  total: UseRow;
  by_day: Record<string, UseRow>;
  by_month: Record<string, UseRow>;
  by_hour: Record<string, UseRow>;
  by_model: Record<string, UseRow>;
  by_tool: Record<string, UseRow>;
}

export const COUNTS: string[];
export const KNOWN_TOOLS: string[];
export const SCENARIOS: readonly ["low", "central", "high"];
export const TOOLS: string[];
export function blankCall(): Partial<Call>;
export function callKey(c: Partial<Call>): string;
export function isLive(c: Partial<Call>): boolean;
export function toolOf(c: Partial<Call>): string;
export function mergeCall(a: Call, b: Call): Call;
export function dedupeCalls(calls: Iterable<Partial<Call>>): Call[];
export function cleanPushedCall(row: unknown): Call | null;
export function toLedgerRow(c: Call): Call;
export const OTEL_EVENTS: Record<string, (attrs: Record<string, unknown>, record: unknown) => Call | null>;
export function otlpToCalls(body: unknown, opts: { project: string | string[]; attribute?: string }): { calls: Call[]; skipped: number };
export function classify(model: string, factors: unknown): { class: string; multiplier: number; match: string; basis?: string };
export function callWh(call: Partial<Call>, factors: unknown): Range;
export function summarize(calls: Iterable<Partial<Call>>, factors: unknown): AiSummary;

export interface AgentPaths { claudeProjects: string; codexHome: string; geminiDir: string; antigravityFile: string }
export function defaultPaths(env?: Record<string, string | undefined>): AgentPaths;
export function gather(opts: { match: RegExp; since?: number; tools?: string[]; paths?: Partial<AgentPaths>; now?: string }): Promise<{
  found: Map<string, Call>;
  report: Record<string, { files: number; records: number; shortfalls?: number }>;
}>;
export function writeLedger(found: Map<string, Call>, opts: { dir: string; label: string }): Promise<{ added: number; file: string }>;
export function pushCalls(found: Map<string, Call>, opts: { url: string; token: string; stateFile: string; batchSize?: number; fetchImpl?: typeof fetch }): Promise<{ pushed: number }>;
export function collectCalls(projectsDir: string, match: RegExp, since?: number): Promise<{ calls: Map<string, Call>; files: number }>;
export function unloggedCalls(projectsDir: string, match: RegExp, calls: Map<string, Call>, since?: number): Promise<Call[]>;
export function logLineToCall(line: string): (Call & { cwd: string | null }) | null;
export function collectCodex(codexHome: string, match: RegExp, since?: number): Promise<{ calls: Map<string, Call>; files: number }>;
export function parseRollout(text: string, match: RegExp): Call[];
export function codexUsage(usage: unknown): Pick<Call, "input" | "cache_write" | "cache_write_1h" | "cache_read" | "output" | "thinking" | "web_search" | "web_fetch">;
export function collectGemini(geminiDir: string, match: RegExp, since?: number): Promise<{ calls: Map<string, Call>; files: number }>;
export function geminiMessageToCall(message: unknown, session: string): Call | null;
export function collectAntigravity(file: string, since?: number): Promise<{ calls: Map<string, Call>; files: number }>;
export function usageLine(state: Record<string, string>, payload: unknown, match: RegExp, now?: string): Record<string, unknown> | null;
export function runStatusline(opts?: { input?: string; env?: Record<string, string | undefined>; stdout?: { write(s: string): unknown } }): void;
export function setupMachine(opts: {
  endpoint?: string; token?: string; match?: string; project?: string; tools?: string[] | null;
  force?: boolean; check?: boolean; remove?: boolean; env?: Record<string, string | undefined>;
  log?: (line: string) => void; fetchImpl?: typeof fetch;
}): Promise<{ tools: string[]; skipped?: boolean }>;

export interface Leg { date: string; from?: string; to?: string; distance_km?: number; cabin?: string; [k: string]: unknown }
export interface TravelLedger { trips?: Array<{ id?: string; purpose?: string; travellers?: number; legs?: Leg[]; [k: string]: unknown }>; airports?: Record<string, { name?: string; country?: string; lat: number; lon: number }> }
export interface FlightFactors { version: string; classes: Record<string, { with_rf: number; without_rf: number; wtt: number }>; earth_radius_km: number; airports: Record<string, { name?: string; country?: string; lat: number; lon: number }>; countries: Record<string, string>; [k: string]: unknown }
export function loadFlightFactors(opts?: { flightFactors?: string | null; airports?: string | null }): Promise<FlightFactors>;
export function greatCircleKm(from: string, to: string, factors: FlightFactors): number;
export function legKg(leg: Leg, travellers: number, factors: FlightFactors): { pkm: number; kg: Range };
export function travelByMonth(ledger: TravelLedger, factors: FlightFactors, today?: string): MonthMap;
export function summarizeTravel(ledger: TravelLedger, factors: FlightFactors, today?: string): {
  factors_version: string;
  total: { flights: number; pkm: number; kg_co2e: Range };
  trips: Array<{ id?: string; purpose: string | null; month: string | null; countries: string[]; flights: number; pkm: number; kg_co2e: Range }>;
};

export interface OtherEntry { date: string; category: string; description?: string; kg_co2e?: number | Range; quantity?: number; unit?: string; kg_co2e_per_unit?: number | Range; [k: string]: unknown }
export function entryKg(entry: OtherEntry): Range;
export function otherByMonth(ledger: { entries?: OtherEntry[] }, today?: string): Record<string, MonthMap>;

export interface SeriesRow { month: string; values: Record<string, Range>; total: Range }
export interface ShownYear { year: string; values: Record<string, number>; total: number; low: number; high: number; digits: Record<string, number> }
export interface ShownMonth { month: string; values: Record<string, number>; total: number; digits: Record<string, number> }
export interface Shown { sources: string[]; totals: Record<string, { shown: number; low: number; high: number }>; years: ShownYear[]; months: ShownMonth[] }
export function monthsBetween(from: string, to: string): string[];
export function monthlySeries(sources: Record<string, MonthMap>, endMonth: string): SeriesRow[];
export function digitsFor(n: number): number;
export function roundTo(n: number, digits: number): number;
export function roundToSum(values: number[], digits: number, target?: number): number[];
export function shownFigures(series: SeriesRow[], opts?: { digits?: (n: number) => number }): Shown;
export const EQUIVALENT_FACTORS: Record<string, Record<string, unknown>>;
export function equivalents(totalKg: number): { sentence: string | null; segments: Array<string | { value: number; text: string }>; caveat: string | null };

export interface ProjectConfig {
  name: string | null; match: string | null; aiLedgerDir: string | null; aiLiveStore: string | null;
  travelLedger: string | null; otherLedger: string | null; aiFactors: string | null; flightFactors: string | null;
  airports: string | null; equivalents: boolean; file: string | null;
}
export const AI: "ai_use";
export const AIR: "air_travel";
export function loadAiFactors(file?: string | null): Promise<Record<string, unknown>>;
export function readAiRows(cfg: Pick<ProjectConfig, "aiLedgerDir" | "aiLiveStore">): Promise<{ rows: Call[]; live: number }>;
export interface Report {
  name: string | null; today: string; labels: Record<string, string>; shown: Shown;
  equivalents: ReturnType<typeof equivalents> | null;
  ai: { summary: AiSummary; live_records: number; factors: Record<string, unknown> };
  flight_factors: { version: string; source: string; url: string };
}
export interface PublicReport {
  name: string | null; as_of: string; unit: "kg CO2e"; sources: string[]; labels: Record<string, string>;
  totals: Shown["totals"]; years: ShownYear[]; months: ShownMonth[]; equivalents: string | null;
  ai_use: { model_requests: number; tokens: number; kwh: Range };
  factors: { ai_energy: string; flights: string };
}
export function buildReport(cfg: Partial<ProjectConfig>, opts?: { today?: string }): Promise<Report>;
export function publicReport(report: Report): PublicReport;
export function renderHtml(pub: PublicReport, opts?: { title?: string | null; intro?: string | null }): string;

export function machineHome(env?: Record<string, string | undefined>): string;
export function loadMachineConfig(env?: Record<string, string | undefined>): Promise<Record<string, unknown>>;
export function loadProjectConfig(opts?: { file?: string | null; cwd?: string }): Promise<ProjectConfig>;
export function endpoints(url: string): { base: string; logs: string; calls: string };

export { createCollector, fileStore, memoryStore } from "./collector.js";
