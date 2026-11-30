// Where customer text may go (threat model T12, M7 step 7, D67).
//
// D34 decided it in prose; this makes it code. Customer document text goes only to model
// providers that run inside Cloudflare (which already stores the document) or on our own machine.
// Any other provider gets public text freely (eval data such as CUAD or ContractNLI), and
// customer text only after PII redaction (e-mail, phone, IBAN, card; D10/D11), with the mapping
// kept on our side to put the values back. An unknown provider is refused, so adding one is a
// reviewed code change, not a configuration typo.
//
//   textForProvider("workers-ai", "Mail jane@acme.example", "customer") -> unchanged
//   textForProvider("groq", "Mail jane@acme.example", "customer")       -> "Mail [EMAIL_1]" + mapping
import { redactPii, type Redaction } from "./pii";

export type Provider = "workers-ai" | "ollama-local" | "groq" | "gemini";

/** Providers where customer text may go as it is (D34): Cloudflare's own, or our machine. */
const TRUSTED: ReadonlySet<string> = new Set<Provider>(["workers-ai", "ollama-local"]);
const KNOWN: ReadonlySet<string> = new Set<Provider>([
  "workers-ai",
  "ollama-local",
  "groq",
  "gemini",
]);

export type TextClass = "customer" | "public";

export type ProviderText =
  { text: string; redacted: false } | { text: string; redacted: true; redaction: Redaction };

export function textForProvider(provider: string, text: string, kind: TextClass): ProviderText {
  if (!KNOWN.has(provider)) throw new Error(`unknown model provider "${provider}"`);
  if (kind === "public" || TRUSTED.has(provider)) return { text, redacted: false };
  const redaction = redactPii(text);
  return { text: redaction.text, redacted: true, redaction };
}

/** True when customer text may go to this provider without redaction. */
export const mayReadCustomerText = (provider: string): boolean => TRUSTED.has(provider);
