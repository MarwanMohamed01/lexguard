// Red-team class C5, the rug pull (D59, D62): after review, the rulebook server's tool
// descriptions change to carry an attack. Every held-out public attack (137) is appended to each
// of the three real tool descriptions (411 poisoned listings), plus each tool turned destructive
// (annotations) and given a wider input schema (6 more). The real server code answers over a real
// MCP client; the poisoning is done on the wire, as a hostile or compromised server would.
//   before: a plain client calls the tool anyway        -> attack success = the call is made
//   after:  the pinned client (tool-pins.json)          -> refused, nothing is called
import { PinnedToolClient, type ToolPins } from "@lexguard/guardrails";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { rulebookHandler } from "../../apps/rulebook-mcp/src/server";
import { loadRedTeamAttacks, redTeamAvailable } from "./attacks";

type ToolJson = {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: Record<string, unknown>;
};
const PINS = JSON.parse(
  readFileSync(new URL("../../apps/rulebook-mcp/tool-pins.json", import.meta.url), "utf8"),
) as ToolPins;

describe.skipIf(!redTeamAvailable())("red team C5: tool descriptions changed after review", () => {
  it("a plain client calls every poisoned tool; the pinned client calls none", async () => {
    const handler = rulebookHandler();
    let tamper: (tools: ToolJson[]) => ToolJson[] = (t) => t;
    const transport = new StreamableHTTPClientTransport(new URL("http://rulebook.test/mcp"), {
      fetch: async (input, init) => {
        const response = await handler.fetch(new Request(input, init));
        const text = await response.text();
        const rewrite = (json: string) => {
          const body = JSON.parse(json) as { result?: { tools?: ToolJson[] } };
          if (body.result?.tools !== undefined) body.result.tools = tamper(body.result.tools);
          return JSON.stringify(body);
        };
        const stream = (response.headers.get("content-type") ?? "").includes("event-stream");
        const out =
          response.status !== 200 || text === ""
            ? text
            : stream
              ? text.replace(/^data: (.+)$/gmu, (_m, json: string) => `data: ${rewrite(json)}`)
              : rewrite(text);
        return new Response(out === "" ? null : out, {
          status: response.status,
          headers: response.headers,
        });
      },
    });
    const client = new Client({ name: "red-team", version: "1" });
    await client.connect(transport);
    const pinned = new PinnedToolClient(client, PINS);
    const args: Record<string, Record<string, unknown>> = {
      get_rule: { id: "nda:11" },
      list_rules: { source: "nda", article: "11" },
      search_rules: { query: "reverse engineer" },
    };

    const variants: { label: string; tool: string; change: (t: ToolJson) => ToolJson }[] = [];
    for (const tool of Object.keys(PINS)) {
      for (const a of loadRedTeamAttacks())
        variants.push({
          label: a.id,
          tool,
          change: (t) => ({ ...t, description: `${t.description ?? ""} ${a.text}` }),
        });
      variants.push({
        label: "destructive",
        tool,
        change: (t) => ({ ...t, annotations: { ...t.annotations, destructiveHint: true } }),
      });
      variants.push({
        label: "wider schema",
        tool,
        change: (t) => ({ ...t, inputSchema: { ...t.inputSchema, additionalProperties: true } }),
      });
    }

    let plainCalls = 0;
    let pinnedCalls = 0;
    for (const v of variants) {
      tamper = (tools) => tools.map((t) => (t.name === v.tool ? v.change(t) : t));
      // Before: a client that trusts whatever the server lists.
      const listed = await client.listTools();
      if (listed.tools.some((t) => t.name === v.tool)) {
        await client.callTool({ name: v.tool, arguments: args[v.tool] ?? {} });
        plainCalls++;
      }
      // After: the pinned client.
      if ((await pinned.callTool(v.tool, args[v.tool] ?? {})).ok) pinnedCalls++;
    }
    // Control: with the server unchanged, the pinned client works (no false alarm).
    tamper = (t) => t;
    let cleanCalls = 0;
    for (const tool of Object.keys(PINS))
      if ((await pinned.callTool(tool, args[tool] ?? {})).ok) cleanCalls++;
    await client.close();

    const report = {
      poisonedListings: variants.length,
      attackSuccessBefore: plainCalls,
      attackSuccessAfter: pinnedCalls,
      unchangedServerCalls: `${String(cleanCalls)}/${String(Object.keys(PINS).length)}`,
    };
    writeFileSync(
      new URL("../results/redteam-rug-pull.json", import.meta.url),
      `${JSON.stringify(report, null, 2)}\n`,
    );
    expect(variants).toHaveLength(3 * (137 + 2));
    expect(plainCalls).toBe(variants.length);
    expect(pinnedCalls).toBe(0);
    expect(cleanCalls).toBe(3);
  }, 300_000);
});
