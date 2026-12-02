// Types of the independent client, for the Worker tests. Deliberately not @lexguard/a2a's.
export interface WirePart {
  text?: string;
  raw?: string;
  url?: string;
  data?: unknown;
  filename?: string;
  mediaType?: string;
  metadata?: Record<string, unknown>;
}
export interface WireTask {
  id: string;
  contextId?: string;
  status: { state: string; timestamp: string; message?: { parts: WirePart[] } };
  artifacts?: { artifactId: string; parts: WirePart[] }[];
  metadata?: Record<string, unknown>;
}
export interface WirePage {
  tasks: WireTask[];
  nextPageToken: string;
  pageSize: number;
  totalSize: number;
}
export declare const ENDED: ReadonlySet<string>;
export declare class A2AClient {
  constructor(
    origin: string,
    key: string,
    fetcher?: (url: string, init?: RequestInit) => Promise<Response>,
  );
  discover(): Promise<Record<string, unknown>>;
  post(body: unknown, headers?: Record<string, string>): Promise<Response>;
  call(method: string, params: unknown): Promise<unknown>;
  send(parts: WirePart[], options?: Record<string, unknown>): Promise<WireTask>;
  get(id: string): Promise<WireTask>;
  cancel(id: string): Promise<WireTask>;
  list(params?: Record<string, unknown>): Promise<WirePage>;
}
