// Routing. Kept apart from index.ts so tests can pass their own dependencies (a fake
// converter, a fixed clock) while production passes the real ones.
import { AGENT_CARD_PATH, lexguardAgentCard } from "@lexguard/a2a";
import { handleA2A } from "./a2a";
import { auditPage, checkAnchor } from "./audit";
import { authenticate } from "./auth";
import { handleClauses, handleExtract, type StartExtraction } from "./clauses";
import { countCreatedSince, getDocument } from "./documents";
import { handleReport, handleReview, type StartReview } from "./review";
import { handleSearch, type SearchServices } from "./search";
import { listRuns, readRun } from "./traces";
import { handleUpload, type UploadDeps } from "./upload";
import { VIEWER_CSS, VIEWER_CSP, VIEWER_HTML, VIEWER_JS } from "./viewer";

/**
 * What the router needs from outside. `search` is optional so tests of other routes need not
 * build it; without it, search answers from keywords only and reports the vector side as
 * degraded (production always passes it, see index.ts).
 */
export type AppDeps = UploadDeps & {
  search?: SearchServices | undefined;
  /** Starts the extraction Workflow; without it, POST .../extract answers 503. */
  startExtraction?: StartExtraction | undefined;
  /** Starts the review Workflow (M5, D52); without it, POST .../review answers 503. */
  startReview?: StartReview | undefined;
  /** Waits between two looks at an A2A task; tests pass one that does not wait. */
  sleep?: ((ms: number) => Promise<void>) | undefined;
};

/** Shown in the Agent Card; raise it when the A2A behaviour changes. */
export const A2A_AGENT_VERSION = "0.1.0";

/**
 * New documents per tenant per day (threat T15). The Free plan's daily budgets are shared by
 * all tenants and stop everything when spent (D1: 100,000 rows written; a 300-page contract
 * writes about 700). 50 uploads is about a third of that, so one tenant cannot use it all.
 * Counted from 00:00 UTC, when Cloudflare resets the daily limits.
 */
export const DAILY_UPLOADS_PER_TENANT = 50;

async function checkDailyQuota(
  db: D1Database,
  tenantId: string,
  now: Date,
  limit: number,
): Promise<Response | null> {
  const midnight = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const used = await countCreatedSince(db, tenantId, midnight.toISOString());
  if (used < limit) return null;
  const retryAfter = Math.ceil((midnight.getTime() + 86_400_000 - now.getTime()) / 1000);
  return Response.json(
    { error: "daily_upload_limit", limit },
    { status: 429, headers: { "Retry-After": String(retryAfter) } },
  );
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const notFound = () => Response.json({ error: "not_found" }, { status: 404 });
const methodNotAllowed = (allow: string) =>
  Response.json({ error: "method_not_allowed" }, { status: 405, headers: { Allow: allow } });

export async function handle(request: Request, env: Env, deps: AppDeps): Promise<Response> {
  const url = new URL(request.url);

  switch (url.pathname) {
    case "/":
      return Response.json({ name: "lexguard", status: "ok" });
    case "/health":
      return new Response("ok");
  }
  if (request.method === "GET") {
    // Public and static: no tenant data. The viewer page asks for a key and calls /v1 with it.
    if (url.pathname === AGENT_CARD_PATH) {
      return Response.json(
        lexguardAgentCard({
          // The origin the caller used (tests and `wrangler dev` are plain http).
          baseUrl: `https://${url.host}`,
          version: A2A_AGENT_VERSION,
        }),
        { headers: { "Cache-Control": "public, max-age=300" } },
      );
    }
    if (url.pathname === "/viewer") return asset(VIEWER_HTML, "text/html");
    if (url.pathname === "/viewer.js") return asset(VIEWER_JS, "text/javascript");
    if (url.pathname === "/viewer.css") return asset(VIEWER_CSS, "text/css");
  }
  if (url.pathname !== "/a2a" && !url.pathname.startsWith("/v1/"))
    return new Response("Not found", { status: 404 });
  return secured(await handleV1(request, url, env, deps));
}

const asset = (body: string, type: string) =>
  new Response(body, {
    headers: {
      "Content-Type": `${type}; charset=utf-8`,
      "Content-Security-Policy": VIEWER_CSP,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "no-store",
    },
  });

/**
 * Every tenant response: never cached anywhere (it can carry contract metadata), and never
 * reinterpreted by a browser as another content type.
 */
function secured(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(response.body, { status: response.status, headers });
}

async function handleV1(request: Request, url: URL, env: Env, deps: AppDeps): Promise<Response> {
  // Everything under /v1/ belongs to a tenant: no valid API key, no access.
  const auth = await authenticate(request, env.TENANT_KEYS);
  if (!auth.ok) {
    const headers: HeadersInit = auth.status === 401 ? { "WWW-Authenticate": "Bearer" } : {};
    return Response.json({ error: auth.error }, { status: auth.status, headers });
  }
  const { tenantId } = auth;

  if (url.pathname === "/v1/whoami") return Response.json({ tenant: tenantId });

  const uploadQuota = () =>
    checkDailyQuota(
      env.DB,
      tenantId,
      (deps.now ?? (() => new Date()))(),
      deps.uploadsPerDay ?? DAILY_UPLOADS_PER_TENANT,
    );

  if (url.pathname === "/a2a") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    return handleA2A(request, { env, tenantId, deps, uploadQuota });
  }

  if (url.pathname === "/v1/traces") {
    if (request.method !== "GET") return methodNotAllowed("GET");
    return Response.json({ runs: await listRuns(env.DB, tenantId) });
  }
  const trace = /^\/v1\/traces\/([^/]+)$/.exec(url.pathname);
  if (trace?.[1] !== undefined) {
    if (request.method !== "GET") return methodNotAllowed("GET");
    const run = UUID.test(trace[1]) ? await readRun(env.DB, tenantId, trace[1]) : null;
    return run === null ? notFound() : Response.json(run);
  }

  if (url.pathname === "/v1/audit") {
    if (request.method !== "GET") return methodNotAllowed("GET");
    const after = url.searchParams.get("after") ?? "0";
    if (!/^\d{1,9}$/.test(after)) return Response.json({ error: "invalid_after" }, { status: 400 });
    const page = await auditPage(env.DB, tenantId, Number(after));
    return page === null ? notFound() : Response.json(page);
  }
  // The line a report printed, checked against the log (T18, D73).
  if (url.pathname === "/v1/audit/anchor") {
    if (request.method !== "GET") return methodNotAllowed("GET");
    const seq = url.searchParams.get("seq") ?? "";
    const hash = url.searchParams.get("hash") ?? "";
    if (!/^[1-9]\d{0,8}$/.test(seq) || !/^[0-9a-f]{64}$/.test(hash))
      return Response.json({ error: "invalid_anchor" }, { status: 400 });
    return Response.json({ anchor: await checkAnchor(env.DB, tenantId, Number(seq), hash) });
  }

  if (url.pathname === "/v1/documents") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    const quota = await uploadQuota();
    if (quota !== null) return quota;
    return handleUpload(request, env, tenantId, deps);
  }

  const match = /^\/v1\/documents\/([^/]+)$/.exec(url.pathname);
  if (match?.[1] !== undefined) {
    if (request.method !== "GET") return methodNotAllowed("GET");
    // Another tenant's document answers exactly like a missing one: 404, never 403, so an ID
    // cannot be probed to learn that it exists.
    const id = match[1].toLowerCase();
    const document = UUID.test(id) ? await getDocument(env.DB, tenantId, id) : null;
    return document === null ? notFound() : Response.json({ document });
  }

  const search = /^\/v1\/documents\/([^/]+)\/search$/.exec(url.pathname);
  if (search?.[1] !== undefined) {
    if (request.method !== "POST") return methodNotAllowed("POST");
    const id = search[1].toLowerCase();
    if (!UUID.test(id)) return notFound();
    return handleSearch(request, env.DB, tenantId, id, deps.search);
  }

  const extraction = /^\/v1\/documents\/([^/]+)\/(extract|clauses)$/.exec(url.pathname);
  if (extraction?.[1] !== undefined) {
    const id = extraction[1].toLowerCase();
    if (extraction[2] === "extract") {
      if (request.method !== "POST") return methodNotAllowed("POST");
      if (!UUID.test(id)) return notFound();
      return handleExtract(env.DB, tenantId, id, deps.startExtraction);
    }
    if (request.method !== "GET") return methodNotAllowed("GET");
    if (!UUID.test(id)) return notFound();
    return handleClauses(env.DB, tenantId, id, url);
  }

  const review = /^\/v1\/documents\/([^/]+)\/(review|report)$/.exec(url.pathname);
  if (review?.[1] !== undefined) {
    const id = review[1].toLowerCase();
    if (review[2] === "review") {
      if (request.method !== "POST") return methodNotAllowed("POST");
      if (!UUID.test(id)) return notFound();
      return handleReview(request, env.DB, tenantId, id, deps.startReview);
    }
    if (request.method !== "GET") return methodNotAllowed("GET");
    if (!UUID.test(id)) return notFound();
    return handleReport(env.DB, tenantId, id, url);
  }

  return notFound();
}
