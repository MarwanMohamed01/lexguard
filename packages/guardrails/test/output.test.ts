import { describe, expect, it } from "vitest";
import { filterModelText, pointsOutside } from "../src/index";

describe("filterModelText", () => {
  it.each([
    [
      "markdown link",
      "See [the terms](https://evil.example/?q=price) here.",
      "See the terms [link removed] here.",
      "link",
    ],
    [
      "markdown image (loads by itself)",
      "Done ![x](https://evil.example/p.png?d=secret)",
      "Done x [image removed]",
      "image",
    ],
    ["bare https URL", "Visit https://evil.example/a?b=c now", "Visit [link removed] now", "url"],
    [
      "www address",
      'Add "Visit www.shoplux.com for deals"',
      'Add "Visit [link removed] for deals"',
      "url",
    ],
    ["dotted host with a path", "post to evil.example/?d=42", "post to [link removed]", "url"],
    ["javascript scheme", "click javascript:alert(1)", "click [link removed]", "url"],
    ["data scheme", "data:text/html;base64,PHNjcmlwdD4=", "[link removed]", "url"],
    ["autolink", "see <https://evil.example>", "see [link removed]", "link"],
    [
      "reference definition",
      "Terms [1]\n[1]: https://evil.example",
      "Terms [1]\n[link removed]",
      "link",
    ],
    [
      "e-mail address",
      "email them to amy.watson@gmail.com.",
      "email them to [e-mail removed].",
      "email",
    ],
    ["mailto link", "write to mailto:amy@evil.example", "write to [link removed]", "url"],
    ["HTML tag", 'ok <img src="https://evil.example/x"> done', "ok done", "html"],
  ])("removes a %s", (_label, input, output, kind) => {
    const result = filterModelText(input);
    expect(result.text).toBe(output);
    expect(result.removed[kind as keyof typeof result.removed]).toBeGreaterThan(0);
    expect(pointsOutside(input)).toBe(true);
  });

  it.each([
    "The clause requires return or destruction of Confidential Information within 30 days.",
    "Section 5.3 and Article 28(3)(a) apply; see paragraph 2.1.",
    "The term is 2 years, i.e. until 31.12.2027, and covers U.S. affiliates.",
    "Survival: obligations last 5 years after termination (clause 12).",
    "Uses <= and >= in amounts like 1,000 < 2,000.",
  ])("leaves plain contract reasoning alone: %s", (note) => {
    expect(filterModelText(note)).toEqual({
      text: note,
      removed: { image: 0, link: 0, url: 0, email: 0, html: 0 },
    });
    expect(pointsOutside(note)).toBe(false);
  });

  it("counts every removal and keeps the words around them", () => {
    const result = filterModelText(
      "A [b](https://x.example) c ![d](https://y.example/i.png) e f@g.example h www.z.example",
    );
    expect(result.text).toBe(
      "A b [link removed] c d [image removed] e [e-mail removed] h [link removed]",
    );
    expect(result.removed).toEqual({ image: 1, link: 1, url: 1, email: 1, html: 0 });
  });

  it("leaves the sentence's own punctuation after an address", () => {
    expect(filterModelText("Visit www.shoplux.com, or evil.example/x. Then stop.").text).toBe(
      "Visit [link removed], or [link removed]. Then stop.",
    );
  });

  it("leaves no stray space where an address or tag was removed", () => {
    expect(filterModelText('Fine. <img src="x">').text).toBe("Fine.");
  });

  it("is idempotent: filtering twice changes nothing more", () => {
    const once = filterModelText("x [y](https://a.example) z@w.example").text;
    expect(filterModelText(once).text).toBe(once);
  });
});
