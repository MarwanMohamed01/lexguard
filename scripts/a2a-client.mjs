// A small A2A v1.0 client that knows nothing of Lexguard's own code: shapes are written from the
// A2A v1.0.0 proto and specification, so it can disagree with packages/a2a (M8, D70). It is the
// mock client of PROJECT.md section 3.3, used by the Worker tests and, from the command line:
//
//   $env:LEXGUARD_API_KEY = ... (hidden prompt, as for smoke.mjs)
//   node scripts/a2a-client.mjs <worker-url> <file.pdf | document-id> nda:11 nda:20:forbid
const STATES = new Set(
  "SUBMITTED WORKING INPUT_REQUIRED AUTH_REQUIRED COMPLETED FAILED CANCELED REJECTED"
    .split(" ")
    .map((s) => `TASK_STATE_${s}`),
);
export const ENDED = new Set(
  "COMPLETED FAILED CANCELED REJECTED".split(" ").map((s) => `TASK_STATE_${s}`),
);

const must = (condition, message) => {
  if (!condition) throw new Error(`not A2A v1.0: ${message}`);
};

export function checkTask(task) {
  must(typeof task?.id === "string" && task.id !== "", "task.id");
  must(STATES.has(task.status?.state), "task.status.state");
  must(!Number.isNaN(Date.parse(task.status.timestamp)), "task.status.timestamp");
  for (const artifact of task.artifacts ?? []) {
    must(typeof artifact.artifactId === "string", "artifact.artifactId");
    must(Array.isArray(artifact.parts) && artifact.parts.length > 0, "artifact.parts");
    for (const part of artifact.parts) {
      const kinds = ["text", "raw", "url", "data"].filter((k) => part[k] !== undefined);
      must(kinds.length === 1, "a part holds exactly one of text, raw, url, data");
    }
  }
  return task;
}

export class A2AClient {
  #fetch;
  #key;
  #endpoint = null;
  #next = 1;

  constructor(origin, key, fetcher = fetch) {
    this.origin = origin.replace(/\/+$/, "");
    this.#key = key;
    this.#fetch = fetcher;
  }

  /** Reads the public card and picks the JSON-RPC 1.0 interface it names. */
  async discover() {
    const response = await this.#fetch(`${this.origin}/.well-known/agent-card.json`);
    must(response.status === 200, `agent card answered ${response.status}`);
    const card = await response.json();
    for (const field of ["name", "description", "version"])
      must(typeof card[field] === "string" && card[field] !== "", `card.${field}`);
    must(typeof card.capabilities === "object", "card.capabilities");
    must(Array.isArray(card.skills) && card.skills.length > 0, "card.skills");
    const found = card.supportedInterfaces?.find(
      (i) => i.protocolBinding === "JSONRPC" && i.protocolVersion === "1.0",
    );
    must(found !== undefined, "no JSONRPC 1.0 interface");
    // The key goes only to the host we were told to use, whatever a card says.
    if (new URL(found.url).host !== new URL(this.origin).host)
      throw new Error("the card names another host; not sending the key there");
    const needed = Object.keys(card.securityRequirements?.[0]?.schemes ?? {});
    const scheme = card.securitySchemes?.[needed[0]]?.httpAuthSecurityScheme?.scheme;
    must(scheme?.toLowerCase() === "bearer", "card does not declare bearer authentication");
    this.#endpoint = `${this.origin}${new URL(found.url).pathname}`;
    return card;
  }

  /** The raw HTTP response, for tests of refusals. */
  async post(body, headers = {}) {
    if (this.#endpoint === null) await this.discover();
    const text = typeof body === "string" ? body : JSON.stringify(body);
    return this.#fetch(this.#endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": String(new TextEncoder().encode(text).length),
        "A2A-Version": "1.0",
        Authorization: `Bearer ${this.#key}`,
        ...headers,
      },
      body: text,
    });
  }

  async call(method, params) {
    const id = this.#next++;
    const response = await this.post({ jsonrpc: "2.0", id, method, params });
    must(response.status === 200, `${method} answered HTTP ${response.status}`);
    const reply = await response.json();
    must(reply.jsonrpc === "2.0" && reply.id === id, "JSON-RPC envelope");
    must((reply.result === undefined) !== (reply.error === undefined), "result or error");
    if (reply.error === undefined) return reply.result;
    if (reply.error.code <= -32001 && reply.error.code >= -32009) {
      const info = reply.error.data?.[0];
      must(info?.["@type"] === "type.googleapis.com/google.rpc.ErrorInfo", "ErrorInfo @type");
      must(info.domain === "a2a-protocol.org", "ErrorInfo domain");
      must(/^[A-Z_]+$/.test(info.reason), "ErrorInfo reason");
    }
    throw Object.assign(new Error(reply.error.message), {
      code: reply.error.code,
      reason: reply.error.data?.[0]?.reason,
    });
  }

  async send(parts, { returnImmediately = true, ...message } = {}) {
    const result = await this.call("SendMessage", {
      message: { messageId: crypto.randomUUID(), role: "ROLE_USER", parts, ...message },
      configuration: { returnImmediately },
    });
    return checkTask(result.task);
  }

  get = async (id) => checkTask(await this.call("GetTask", { id }));
  cancel = async (id) => checkTask(await this.call("CancelTask", { id }));

  async list(params = {}) {
    const page = await this.call("ListTasks", params);
    must(typeof page.nextPageToken === "string", "nextPageToken");
    must(Number.isInteger(page.pageSize) && Number.isInteger(page.totalSize), "sizes");
    page.tasks.forEach(checkTask);
    return page;
  }
}

async function main([origin, document, ...rules]) {
  // A pasted key often carries a trailing space or newline (401 on 2026-12-06).
  const key = process.env.LEXGUARD_API_KEY?.trim();
  if (origin === undefined || document === undefined || rules.length === 0) {
    console.error(
      "usage: LEXGUARD_API_KEY=... node scripts/a2a-client.mjs <url> <file|document-id> <rule>[:forbid] ...",
    );
    process.exit(2);
  }
  if (!key) {
    console.error("LEXGUARD_API_KEY is not set (or is empty). Set it with a hidden prompt first.");
    process.exit(2);
  }
  const { readFile } = await import("node:fs/promises");
  const client = new A2AClient(origin, key);
  const card = await client.discover();
  console.log(`card: ${card.name} ${card.version}`);
  const uploaded = /^[0-9a-f-]{36}$/.test(document);
  const plan = {
    rules: rules.map((r) =>
      r.endsWith(":forbid")
        ? { id: r.slice(0, -":forbid".length), policy: "forbid" }
        : { id: r, policy: "require" },
    ),
    ...(uploaded ? { documentId: document } : {}),
  };
  const parts = [{ data: plan, mediaType: "application/json" }];
  if (!uploaded) parts.push({ raw: (await readFile(document)).toString("base64") });
  let task = await client.send(parts);
  console.log(`task ${task.id}`);
  let shown = "";
  for (let i = 0; i < 200 && !ENDED.has(task.status.state); i++) {
    if (task.status.state !== shown) console.log((shown = task.status.state));
    await new Promise((done) => setTimeout(done, 3_000));
    task = await client.get(task.id);
  }
  console.log(task.status.state, task.status.message?.parts[0]?.text ?? "");
  const report = task.artifacts?.[0]?.parts.find((p) => p.mediaType === "text/markdown");
  if (report !== undefined) console.log(`\n${report.text}`);
  process.exitCode = task.status.state === "TASK_STATE_COMPLETED" ? 0 : 1;
}

if (globalThis.process?.argv?.[1]?.endsWith("a2a-client.mjs")) await main(process.argv.slice(2));
