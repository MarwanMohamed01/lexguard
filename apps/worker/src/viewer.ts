// The trace viewer page (M8, D72): static files with no data in them. The reader types an API key;
// the script keeps it in memory only and sends it in the Authorization header, never in a URL,
// a cookie or storage. Everything from the API is put on the page with textContent, never as
// HTML, and the policy below forbids inline scripts and any other host.
export const VIEWER_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

export const VIEWER_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Lexguard traces</title>
<link rel="stylesheet" href="/viewer.css">
<script src="/viewer.js" defer></script>
</head>
<body>
<h1>Lexguard traces</h1>
<form id="login">
<label for="key">API key</label>
<input id="key" type="password" autocomplete="off" spellcheck="false" required>
<button>Show runs</button>
</form>
<p id="status" role="status"></p>
<main hidden id="main">
<section><h2>Runs</h2><table><thead><tr><th>Started</th><th>Kind</th><th>Document</th><th></th></tr></thead><tbody id="runs"></tbody></table></section>
<section id="run" hidden><h2>Run</h2><p id="summary"></p><table><thead><tr><th>Step</th><th>Start</th><th>Time</th><th>Timeline</th><th>Details</th></tr></thead><tbody id="spans"></tbody></table></section>
<section><h2>Audit log</h2><p><button id="verify" type="button">Check the whole chain</button> <span id="chain"></span></p>
<form id="anchor"><label for="seq">Event number from a report</label><input id="seq" inputmode="numeric" required><label for="hash">Its SHA-256</label><input id="hash" required><button>Check the report's line</button> <span id="anchored"></span></form></section>
</main>
</body>
</html>
`;

export const VIEWER_CSS = `:root { color-scheme: light dark; font-family: system-ui, sans-serif; }
body { margin: 2rem auto; max-width: 70rem; padding: 0 1rem; line-height: 1.45; }
table { border-collapse: collapse; width: 100%; display: block; overflow-x: auto; }
th, td { text-align: left; padding: 0.3rem 0.8rem 0.3rem 0; border-bottom: 1px solid #8884; vertical-align: top; }
td { font-variant-numeric: tabular-nums; }
input, button { font: inherit; padding: 0.3rem 0.5rem; margin: 0.2rem 0.6rem 0.2rem 0.3rem; }
svg { width: 12rem; height: 0.8rem; background: #8882; }
svg rect { fill: #3b7dd8; }
.error svg rect, .bad { fill: #c62828; }
.bad { color: #c62828; font-weight: 600; }
.child td:first-child { padding-left: 1.5rem; }
`;

export const VIEWER_JS = `"use strict";
let key = "";
const $ = (id) => document.getElementById(id);
const row = (cells, className) => {
  const tr = document.createElement("tr");
  if (className) tr.className = className;
  for (const cell of cells) {
    const td = document.createElement("td");
    if (cell instanceof Node) td.append(cell);
    else td.textContent = String(cell);
    tr.append(td);
  }
  return tr;
};
async function api(path) {
  const response = await fetch(path, { headers: { Authorization: "Bearer " + key } });
  if (!response.ok) throw new Error(response.status === 401 ? "This key is not valid." : "The server answered " + response.status + ".");
  return response.json();
}
const guarded = (work) => async (event) => {
  event.preventDefault();
  $("status").textContent = "";
  try { await work(); } catch (error) { $("status").textContent = error.message; }
};
$("login").addEventListener("submit", guarded(async () => {
  key = $("key").value.trim();
  const { runs } = await api("/v1/traces");
  $("key").value = "";
  $("main").hidden = false;
  $("runs").replaceChildren(...runs.map((run) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Open";
    button.addEventListener("click", guarded(() => show(run.id)));
    return row([run.startedAt, run.kind, run.documentId, button]);
  }));
  if (runs.length === 0) $("status").textContent = "No runs in the last 30 days.";
}));
async function show(id) {
  const { run, summary, spans } = await api("/v1/traces/" + id);
  const first = Math.min(...spans.map((s) => s.startMs));
  const total = Math.max(1, summary.durationMs);
  $("run").hidden = false;
  $("summary").textContent = run.kind + " of " + run.documentId + ": " + (summary.durationMs / 1000).toFixed(1) + " s, " +
    summary.modelCalls + " model calls, " + summary.inputTokens + " tokens in, " + summary.outputTokens + " out, " +
    summary.neurons.toFixed(1) + " Neurons (list price $" + summary.costUsd.toFixed(5) + "), " + summary.errorCount + " errors";
  const depth = (span) => (span.parentId === null ? "" : "child");
  const ordered = spans.filter((s) => s.parentId === null).flatMap((s) => [s, ...spans.filter((c) => c.parentId === s.id)]);
  $("spans").replaceChildren(...ordered.map((span) => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 100 10");
    svg.setAttribute("preserveAspectRatio", "none");
    const bar = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    bar.setAttribute("x", String(((span.startMs - first) / total) * 100));
    bar.setAttribute("width", String(Math.max(0.7, ((span.endMs - span.startMs) / total) * 100)));
    bar.setAttribute("height", "10");
    svg.append(bar);
    const details = Object.entries(span.attributes).map(([k, v]) => k + "=" + (typeof v === "number" ? Number(v.toFixed(6)) : v)).join("  ");
    return row([span.name, "+" + (span.startMs - first) + " ms", (span.endMs - span.startMs) + " ms", svg, span.error ? "error: " + span.error + "  " + details : details], depth(span) + (span.status === "error" ? " error" : ""));
  }));
}
$("verify").addEventListener("click", guarded(async () => {
  let after = 0;
  for (;;) {
    const { events, check } = await api("/v1/audit?after=" + after);
    if (!check.ok) {
      $("chain").className = "bad";
      $("chain").textContent = "Broken at event " + check.seq + ": " + check.problem;
      return;
    }
    if (events.length === 0) break;
    after = events[events.length - 1].seq;
  }
  $("chain").className = "";
  $("chain").textContent = after + " events, every link holds.";
}));
$("anchor").addEventListener("submit", guarded(async () => {
  const { anchor } = await api("/v1/audit/anchor?seq=" + encodeURIComponent($("seq").value.trim()) + "&hash=" + encodeURIComponent($("hash").value.trim()));
  $("anchored").className = anchor === "matches" ? "" : "bad";
  $("anchored").textContent = { matches: "Matches: the log up to this event is the one the report saw.", differs: "Differs: the log was rewritten after the report was made.", missing: "Missing: the log no longer has this event." }[anchor];
}));
`;
