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
  /** Original token counts for Gemini CLI and Codex per-request records. */
  raw?: {
    input?: number; cached?: number; output?: number;
    tool?: number; thoughts?: number; written?: number; reasoning?: number;
  };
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
  /** The central kg CO2e, divided into its four terms. */
  kg_co2e_parts: Record<"electricity" | "hardware" | "construction" | "training", number>;
}

export interface AiSummary {
  factors_version: string;
  grid_id: string;
  grid_kg_co2e_per_kwh: number;
  first_call: string | null;
  last_call: string | null;
  shortfall_records: number;
  /** Model names that no pattern matched. They take the frontier class. */
  unplaced_models: string[];
  total: UseRow;
  by_day: Record<string, UseRow>;
  by_month: Record<string, UseRow>;
  by_hour: Record<string, UseRow>;
  by_model: Record<string, UseRow>;
  by_class: Record<string, UseRow>;
  by_tool: Record<string, UseRow>;
}

export type ModelClass = "small" | "mid" | "frontier";
export function blankCall(): Omit<Call, "id" | "ts" | "model" | "tool" | "source" | "unlogged" | "keyless" | "collected_at">;
export function callKey(c: Partial<Call>): string | undefined;
export function dedupeCalls<T extends Partial<Call>>(calls: Iterable<T>): T[];
export function cleanPushedCall(row: unknown, opts?: { tools?: string[] }): Call | null;
export function otlpToCalls(body: unknown, opts: { project: string | string[]; attribute?: string; events?: Record<string, (attrs: Record<string, unknown>, record: unknown) => Call | null> | null }): { calls: Call[]; skipped: number };
/** `placed` is false when no pattern matches the model name; the model then takes the frontier class. */
export function classify(model: string, factors: unknown): { class: ModelClass; placed: boolean; basis: string; pattern?: string };
/** The estimate for one request. `parts` divides the central kg CO2e into its four terms. */
export function callEstimate(call: Partial<Call>, factors: unknown): { class: ModelClass; placed: boolean; effective_tokens: Range; kwh: Range; kg_co2e: Range; parts: UseRow["kg_co2e_parts"] };
export function summarize(calls: Iterable<Partial<Call>>, factors: unknown): AiSummary;

export interface AgentPaths { claudeProjects: string; codexHome: string; geminiDir: string; antigravityFile: string }
/** An agent module: reads one AI tool's local records. */
export interface AgentModule {
  id: string;
  tool: string;
  collect(ctx: { match: RegExp; since: number; env: Record<string, string | undefined>; now: string; paths: AgentPaths }): Promise<{ calls: Map<string, Call> | Call[]; files?: number; [k: string]: unknown }>;
}
export const BUILTIN_AGENTS: AgentModule[];
export function loadAgents(specs?: Array<string | AgentModule>, baseDir?: string): Promise<AgentModule[]>;
export function loadAiFactors(file?: string | null, extraClasses?: Array<{ class: ModelClass; match: string; basis?: string }> | null, region?: string | null): Promise<Record<string, unknown>>;
/** The grid for a grid ID ("WORLD", "EU27", "USA", "SRVC") or a cloud region ("aws:us-east-1"). */
export function resolveGrid(region: string, table: { year?: number; grids: Record<string, { name: string; kg_co2e_per_kwh: number }>; cloud_regions: Record<string, string> }): { id: string; name: string; kg_co2e_per_kwh: number; year: number | undefined };
export function gather(opts: { match: RegExp; since?: number; tools?: string[] | null; agents?: AgentModule[]; paths?: Partial<AgentPaths>; env?: Record<string, string | undefined>; now?: string }): Promise<{
  found: Map<string, Call>;
  report: Record<string, { files: number; records: number; shortfalls?: number }>;
}>;
export function writeRecords(found: Map<string, Call>, opts: { dir: string; label: string }): Promise<{ added: number; file: string; written: boolean }>;
export function pushCalls(found: Map<string, Call>, opts: { url: string; token: string; stateFile: string; batchSize?: number; fetchImpl?: typeof fetch; signal?: AbortSignal }): Promise<{ pushed: number; rejected: number }>;
export function runStatusline(opts?: { input?: string; env?: Record<string, string | undefined>; stdout?: { write(s: string): unknown } }): void;

export interface Leg { date: string; from?: string; to?: string; distance_km?: number; cabin?: string; [k: string]: unknown }
export interface TravelFile { trips?: Array<{ id?: string; purpose?: string; travellers?: number; legs?: Leg[]; [k: string]: unknown }>; airports?: Record<string, { name?: string; country?: string; lat: number; lon: number }> }
export interface FlightFactors { version: string; classes: Record<string, { with_rf: number; without_rf: number; wtt: number }>; earth_radius_km: number; airports: Record<string, { name?: string; country?: string; lat: number; lon: number }>; countries: Record<string, string>; [k: string]: unknown }
export function loadFlightFactors(opts?: { flightFactors?: string | null; airports?: string | null }): Promise<FlightFactors>;
export function legKg(leg: Leg, travellers: number, factors: FlightFactors): { pkm: number; kg: Range };
export function travelByMonth(travel: TravelFile, factors: FlightFactors, today?: string): MonthMap;
export function summarizeTravel(travel: TravelFile, factors: FlightFactors, today?: string): {
  factors_version: string;
  total: { flights: number; pkm: number; kg_co2e: Range };
  trips: Array<{ id?: string; purpose: string | null; month: string | null; countries: string[]; flights: number; pkm: number; kg_co2e: Range }>;
};

export interface OtherEntry { date: string; category: string; description?: string; kg_co2e?: number | Range; quantity?: number; unit?: string; kg_co2e_per_unit?: number | Range; [k: string]: unknown }
export function otherByMonth(doc: { entries?: OtherEntry[] }, today?: string): Record<string, MonthMap>;

export interface SeriesRow { month: string; values: Record<string, Range>; total: Range }
export interface ShownYear { year: string; values: Record<string, number>; total: number; low: number; high: number; digits: Record<string, number> }
export interface ShownMonth { month: string; values: Record<string, number>; total: number; digits: Record<string, number> }
export interface Shown { sources: string[]; totals: Record<string, { shown: number; low: number; high: number }>; years: ShownYear[]; months: ShownMonth[] }
export function monthlySeries(sources: Record<string, MonthMap>, endMonth: string): SeriesRow[];
export function roundToSum(values: number[], digits: number, target?: number): number[];
export function shownFigures(series: SeriesRow[], opts?: { digits?: (n: number) => number }): Shown;
export const EQUIVALENT_FACTORS: Record<string, Record<string, unknown>>;
export function equivalents(totalKg: number): { sentence: string | null; segments: Array<string | { value: number; text: string }>; caveat: string | null };

/** One entry of "sources" in emissions-tracker.json: a module name or path, plus its options. */
export type SourceSpec = string | ({ module: string } & Record<string, unknown>) | SourceModule;
export interface ProjectConfig {
  name: string | null; match: string | null; equivalents: boolean;
  sources: SourceSpec[] | null; agents: Array<string | AgentModule>;
  /** Where `push` and the cloud hook send calls (not the token). */
  collector?: { endpoint?: string };
  baseDir: string; file: string | null; [k: string]: unknown;
}
/** A sentence that `report` prints about a source line. Kept private: `publicReport` does not copy it. */
export interface ReportNote { code: string; text: string; count?: number; file?: string }
/** One report line returned by a source module. `info` and `factors` are published; `details` and `notes` stay private. */
export interface SourceLine {
  key: string; label?: string; months: MonthMap;
  info?: Record<string, unknown>; factors?: Record<string, string>; details?: unknown; notes?: ReportNote[];
}
export interface SourceContext {
  options: Record<string, unknown>; today: string; config: ProjectConfig;
  resolve(path: string | null | undefined): string | null;
}
/** A line with only notes: it belongs to no report line and never appears in the report. */
export interface NotesOnlyLine { key?: null; label?: string; notes: ReportNote[] }
/** A source module: turns some activity into kg CO2e by month. */
export interface SourceModule { name?: string; /** Option names the module accepts besides `key` and `label`. When given, any other option is an error. */ options?: string[]; load(ctx: SourceContext): Promise<Array<SourceLine | NotesOnlyLine>> | Array<SourceLine | NotesOnlyLine> }
export const BUILTIN_SOURCES: Record<string, SourceModule>;
export function resolveSource(spec: SourceSpec, baseDir: string): Promise<SourceModule>;
export function loadSources(cfg: Partial<ProjectConfig>, opts: { today: string }): Promise<Array<(SourceLine & { label: string; notes: ReportNote[] }) | { key: null; label: string | null; months: {}; notes: ReportNote[] }>>;
export interface Report {
  name: string | null; today: string; labels: Record<string, string>; shown: Shown;
  equivalents: ReturnType<typeof equivalents> | null;
  info: Record<string, Record<string, unknown>>; factors: Record<string, string>; details: Record<string, unknown>;
  notes?: Array<ReportNote & { source: string | null; label: string | null }>;
}
export interface PublicReport {
  name: string | null; as_of: string; unit: "kg CO2e"; sources: string[]; labels: Record<string, string>;
  totals: Shown["totals"]; years: ShownYear[]; months: ShownMonth[]; equivalents: string | null;
  info: Record<string, Record<string, unknown>>; factors: Record<string, string>;
}
export function buildReport(cfg: Partial<ProjectConfig>, opts?: { today?: string }): Promise<Report>;
export function publicReport(report: Report): PublicReport;
export function renderHtml(pub: PublicReport, opts?: { title?: string | null; intro?: string | null }): string;

export function loadProjectConfig(opts?: { file?: string | null; cwd?: string }): Promise<ProjectConfig>;
export function withSourceOptions(cfg: ProjectConfig, module: string, extra: Record<string, unknown>): ProjectConfig;
