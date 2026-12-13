import type { Call, ProjectConfig } from "./index.js";

export interface Store {
  append(calls: Call[]): Promise<number>;
  read(): Promise<Call[]>;
}
export interface Collector {
  handle(req: Request): Promise<Response>;
  logs(req: Request): Promise<Response>;
  calls(req: Request): Promise<Response>;
  metrics(req: Request): Promise<Response>;
  traces(req: Request): Promise<Response>;
}
export const MAX_BYTES: number;
export const MAX_CALLS: number;
export function createCollector(opts: {
  token: string | undefined;
  store: Pick<Store, "append"> | null;
  project: string | string[];
  attribute?: string;
  tools?: string[];
  events?: Record<string, (attrs: Record<string, unknown>, record: unknown) => Call | null> | null;
  log?: (line: string) => void;
}): Collector;
export function fileStore(dir: string): Store & { file: string };
export function memoryStore(): Store;
export function startServer(opts: {
  port?: number; host?: string; token: string; storeDir: string; project: string | string[]; tools?: string[];
  report?: Partial<ProjectConfig> | null; log?: (line: string) => void;
}): import("node:http").Server;
