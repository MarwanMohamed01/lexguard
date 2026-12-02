import { A2A_PROTOCOL_VERSION, AgentCard } from "./schema";

export interface LexguardCardOptions {
  // Public HTTPS origin of the deployed Worker, e.g. https://lexguard.example.workers.dev
  baseUrl: string;
  version: string;
}

// Lexguard's public Agent Card, served at AGENT_CARD_PATH. Public information only: the spec
// says cards SHOULD NOT include credentials or internal implementation details.
export function lexguardAgentCard({ baseUrl, version }: LexguardCardOptions): AgentCard {
  const origin = baseUrl.replace(/\/+$/, "");
  return AgentCard.parse({
    name: "Lexguard",
    description:
      "Analyses long contracts and policies (50-300 pages): extracts and classifies clauses, " +
      "checks them against compliance rules, and returns a cited, redlined risk report.",
    supportedInterfaces: [
      { url: `${origin}/a2a`, protocolBinding: "JSONRPC", protocolVersion: A2A_PROTOCOL_VERSION },
    ],
    version,
    capabilities: { streaming: false, pushNotifications: false },
    securitySchemes: {
      apiKey: {
        httpAuthSecurityScheme: {
          description: "A Lexguard API key, sent as a bearer token.",
          scheme: "Bearer",
        },
      },
    },
    securityRequirements: [{ schemes: { apiKey: { list: [] } } }],
    // The review plan is JSON; the document is a PDF or DOCX (what the upload accepts).
    defaultInputModes: [
      "application/json",
      "application/pdf",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ],
    defaultOutputModes: ["application/json", "text/markdown"],
    skills: [
      {
        id: "contract-review",
        name: "Contract review",
        description:
          "Check a contract against the rules you name and return one finding per rule, each " +
          'backed by an exact quote. Send one data part {"rules": [{"id": "nda:11", "policy": ' +
          '"require"}], "documentId": "..."} with the ID of an uploaded document, or leave ' +
          "documentId out and add one raw PDF or DOCX part. Text parts are ignored.",
        tags: ["legal", "contracts", "compliance", "gdpr"],
        examples: ['{"rules": [{"id": "gdpr:28(3)(a)", "policy": "require"}]}'],
      },
    ],
  });
}
