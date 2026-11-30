import { describe, expect, it } from "vitest";
import { mayReadCustomerText, restorePii, textForProvider } from "../src/index";

// A hand-written line (unit test, not a dataset).
const LINE = "Notices to jane.doe@acme.example or +44 20 7946 0958, IBAN GB82WEST12345698765432.";

describe("textForProvider (T12, D67)", () => {
  it("sends customer text unchanged only to Cloudflare's models or our own machine", () => {
    expect(textForProvider("workers-ai", LINE, "customer")).toEqual({
      text: LINE,
      redacted: false,
    });
    expect(textForProvider("ollama-local", LINE, "customer")).toEqual({
      text: LINE,
      redacted: false,
    });
    expect(mayReadCustomerText("workers-ai")).toBe(true);
    expect(mayReadCustomerText("groq")).toBe(false);
  });

  it.each(["groq", "gemini"])("redacts customer text for %s, and can put it back", (provider) => {
    const out = textForProvider(provider, LINE, "customer");
    expect(out.redacted).toBe(true);
    expect(out.text).not.toMatch(/jane\.doe|7946|GB82/u);
    expect(out.text).toMatch(/\[EMAIL_\d\].*\[PHONE_\d\].*\[IBAN_\d\]/u);
    if (out.redacted) expect(restorePii(out.text, out.redaction.mapping)).toBe(LINE);
  });

  it("sends public eval text (CUAD, ContractNLI) to any known provider as it is", () => {
    expect(textForProvider("groq", LINE, "public")).toEqual({ text: LINE, redacted: false });
  });

  it("refuses a provider nobody reviewed, even for public text", () => {
    for (const p of ["openai", "", "Workers-AI", "constructor"])
      expect(() => textForProvider(p, LINE, "public")).toThrow(/unknown model provider/u);
  });
});
