import { describe, expect, it } from "vitest";
import {
  MemoryAnswerStore,
  NearIndex,
  POLICIES,
  cacheKey,
  exactCheckCache,
  cacheMaterial,
  jaccard,
  normalizeText,
  riskProfile,
  routedCheck,
  scopeKey,
  shingles,
  type CacheScope,
  type CheckCache,
  type TierModel,
} from "../src/index";

const SCOPE: CacheScope = {
  tenantId: "acme",
  promptVersion: "check/1",
  rulebookVersion: "nda@1",
  model: "@cf/google/gemma-4-26b-a4b-it",
};
const RULE = { id: "nda:1", text: "All Confidential Information shall be expressly identified." };
const PASSAGES = ["The Receiving Party shall keep it secret.", "Terms last two years."];

describe("normalizeText", () => {
  it("tidies whitespace and full-width forms but keeps case and punctuation", () => {
    const nbsp = String.fromCharCode(0xa0);
    expect(normalizeText("  A \n\t b" + nbsp + "  c ")).toBe("A b c");
    expect(normalizeText(String.fromCharCode(0xff21, 0xff22))).toBe("AB");
    expect(normalizeText("Shall, NOT.")).toBe("Shall, NOT.");
  });
});

describe("cacheKey", () => {
  const key = (scope = SCOPE, rule = RULE, passages = PASSAGES) => cacheKey(scope, rule, passages);

  it("is a 64-character hex SHA-256, the same for the same inputs", async () => {
    const a = await key();
    expect(a).toMatch(/^[0-9a-f]{64}$/u);
    expect(await key()).toBe(a);
  });

  it("ignores whitespace differences only", async () => {
    const base = await key();
    expect(
      await key(SCOPE, RULE, [
        "The  Receiving Party shall\nkeep it secret. ",
        " Terms last two years.",
      ]),
    ).toBe(base);
    expect(await key(SCOPE, { ...RULE, text: `${RULE.text}  ` })).toBe(base);
    expect(
      await key(SCOPE, RULE, ["the receiving party shall keep it secret.", PASSAGES[1] ?? ""]),
    ).not.toBe(base);
  });

  it("changes with every part of the scope: tenant, prompt, rulebook, model", async () => {
    const base = await key();
    for (const change of [
      { tenantId: "other" },
      { promptVersion: "check/2" },
      { rulebookVersion: "nda@2" },
      { model: "@cf/openai/gpt-oss-120b" },
    ]) {
      expect(await key({ ...SCOPE, ...change })).not.toBe(base);
    }
  });

  it("changes with the rule and with the passages, their order and their number", async () => {
    const base = await key();
    expect(await key(SCOPE, { ...RULE, id: "nda:2" })).not.toBe(base);
    expect(await key(SCOPE, { ...RULE, text: "Other rule." })).not.toBe(base);
    expect(await key(SCOPE, RULE, ["Different."])).not.toBe(base);
    expect(await key(SCOPE, RULE, [...PASSAGES].reverse())).not.toBe(base);
    expect(await key(SCOPE, RULE, [...PASSAGES, "Third."])).not.toBe(base);
    expect(await key(SCOPE, RULE, [PASSAGES.join(" ")])).not.toBe(base);
  });

  it("cannot be forged by moving text across field boundaries", async () => {
    const a = await cacheKey({ ...SCOPE, tenantId: "ab", promptVersion: "c" }, RULE, PASSAGES);
    const b = await cacheKey({ ...SCOPE, tenantId: "a", promptVersion: "bc" }, RULE, PASSAGES);
    expect(a).not.toBe(b);
    expect(await key(SCOPE, RULE, ["ab", "c"])).not.toBe(await key(SCOPE, RULE, ["a", "bc"]));
    expect(await key(SCOPE, RULE, ["1:a"])).not.toBe(await key(SCOPE, RULE, ["a"]));
  });

  it("refuses an empty tenant, version, model or rule id", async () => {
    for (const bad of [
      { tenantId: "" },
      { tenantId: "  " },
      { promptVersion: "" },
      { rulebookVersion: "" },
      { model: "" },
    ]) {
      await expect(key({ ...SCOPE, ...bad })).rejects.toThrow(RangeError);
    }
    await expect(key(SCOPE, { ...RULE, id: "" })).rejects.toThrow(RangeError);
  });

  it("starts with a format tag, so a change of key format retires every old key", () => {
    expect(cacheMaterial(SCOPE, RULE, PASSAGES).startsWith("22:lexguard-check-cache/1")).toBe(true);
  });

  it("scopeKey drops the passages but keeps tenant and rule", async () => {
    const base = await scopeKey(SCOPE, RULE);
    expect(await scopeKey(SCOPE, RULE)).toBe(base);
    expect(await scopeKey({ ...SCOPE, tenantId: "x" }, RULE)).not.toBe(base);
    expect(await scopeKey(SCOPE, { ...RULE, id: "nda:3" })).not.toBe(base);
    expect(base).not.toBe(await key());
  });
});

describe("shingles and jaccard", () => {
  it("compares 5-word groups", () => {
    const a = shingles(["one two three four five six"]);
    expect([...a]).toHaveLength(3);
    expect(jaccard(a, a)).toBe(1);
    expect(jaccard(a, shingles(["alpha beta gamma delta epsilon zeta"]))).toBe(0);
    expect(jaccard(new Set(), new Set())).toBe(1);
    expect(jaccard(a, new Set())).toBe(0);
    const b = shingles(["one two three four five seven"]);
    expect(jaccard(a, b)).toBeCloseTo(1 / 5, 6);
  });

  it("gives text shorter than one group its own group, so short texts do not all match", () => {
    expect(jaccard(shingles(["Yes."]), shingles(["No."]))).toBe(0);
    expect(jaccard(shingles(["Yes."]), shingles(["yes"]))).toBe(1);
    expect(shingles([]).size).toBe(0);
  });

  it("keeps passage boundaries, and ignores case and punctuation", () => {
    expect(shingles(["a b c", "d e f"])).not.toEqual(shingles(["a b c d e f"]));
    expect(shingles(["Shall, KEEP it secret now."])).toEqual(
      shingles(["shall keep it secret now"]),
    );
  });
});

describe("riskProfile", () => {
  it("separates a negation, a changed number and a changed modal", () => {
    const base = riskProfile(["The party shall keep it secret for two years."]);
    expect(riskProfile(["The party shall not keep it secret for two years."])).not.toBe(base);
    expect(riskProfile(["The party shall keep it secret for five years."])).not.toBe(base);
    expect(riskProfile(["The party may keep it secret for two years."])).not.toBe(base);
    expect(riskProfile(["The party shan't keep it secret for two years."])).not.toBe(base);
    expect(riskProfile(["Each party shall keep it secret for 24 months."])).not.toBe(base);
    expect(riskProfile(["The party shall keep it secret for 2 years."])).not.toBe(base);
    expect(riskProfile(["Keep it secret for 2 years."])).not.toBe(
      riskProfile(["Keep it secret for 5 years."]),
    );
  });

  it("does not depend on names, order or spacing", () => {
    expect(riskProfile(["Acme shall not disclose it for two years."])).toBe(
      riskProfile(["  Globex   Corp shall not disclose it for two  years."]),
    );
    expect(riskProfile(["a not b", "c no d"])).toBe(riskProfile(["c no d", "a not b"]));
    expect(riskProfile(["isn't"])).toBe(riskProfile(["not"]));
  });
});

describe("NearIndex", () => {
  const long = (tail: string) =>
    `The Receiving Party shall hold the Confidential Information in strict confidence and use it only for the Purpose ${tail}`;

  it("finds a near-identical entry above the threshold, the best one", () => {
    const index = new NearIndex<string>();
    index.add("s", [long("for Acme Corp.")], "acme");
    index.add("s", [long("for Acme Corp. See Exhibit A.")], "acme-exhibit");
    const hit = index.find("s", [long("for Globex Inc.")], { threshold: 0.7, guard: true });
    expect(hit?.value).toBe("acme");
    expect(hit?.similarity).toBeGreaterThan(0.7);
    expect(index.find("s", [long("for Globex Inc.")], { threshold: 0.99, guard: true })).toBeNull();
    expect(
      index.find("s", ["Totally unrelated text about payment terms and fees."], {
        threshold: 0.1,
        guard: true,
      }),
    ).toBeNull();
  });

  it("returns the most similar entry even when a less similar one was added first", () => {
    const index = new NearIndex<string>();
    index.add(
      "s",
      [long("for Acme Corp. See Exhibit A and Schedule B for more detail on this.")],
      "far",
    );
    index.add("s", [long("for Acme Corp.")], "near");
    expect(index.find("s", [long("for Globex Inc.")], { threshold: 0.3, guard: true })?.value).toBe(
      "near",
    );
  });

  it("never looks outside its own scope", () => {
    const index = new NearIndex<string>();
    index.add("tenant-a", [long("for Acme.")], "a");
    expect(index.find("tenant-b", [long("for Acme.")], { threshold: 0.5, guard: true })).toBeNull();
    expect(
      index.find("tenant-a", [long("for Acme.")], { threshold: 0.5, guard: true })?.value,
    ).toBe("a");
  });

  it("the guard blocks a flipped meaning that plain similarity would accept", () => {
    const index = new NearIndex<string>();
    index.add("s", [long("for two years after disclosure.")], "kept");
    const flipped = [
      long("for two years after disclosure.").replace("shall hold", "shall not hold"),
    ];
    expect(index.find("s", flipped, { threshold: 0.4, guard: false })?.value).toBe("kept");
    expect(index.find("s", flipped, { threshold: 0.4, guard: true })).toBeNull();
    const longer = [long("for five years after disclosure.")];
    expect(index.find("s", longer, { threshold: 0.4, guard: false })?.value).toBe("kept");
    expect(index.find("s", longer, { threshold: 0.4, guard: true })).toBeNull();
  });
});

describe("exactCheckCache", () => {
  it("keeps tenants and models apart", async () => {
    const store = new MemoryAnswerStore();
    const mine = exactCheckCache(
      store,
      { tenantId: "a", promptVersion: "p", rulebookVersion: "r" },
      RULE,
      PASSAGES,
      60,
    );
    const theirs = exactCheckCache(
      store,
      { tenantId: "b", promptVersion: "p", rulebookVersion: "r" },
      RULE,
      PASSAGES,
      60,
    );
    await mine.save("small", "m1", "answer");
    expect(await mine.lookup("small", "m1")).toBe("answer");
    expect(await mine.lookup("large", "m1")).toBe("answer");
    expect(await mine.lookup("small", "m2")).toBeNull();
    expect(await theirs.lookup("small", "m1")).toBeNull();
    expect(store.entries.size).toBe(1);
  });
});

// ---- the cache inside a routed check -------------------------------------------------------

const good = JSON.stringify({
  verdict: "agrees",
  quotes: ["shall keep it secret"],
  reason: "ok",
});
const invented = JSON.stringify({
  verdict: "agrees",
  quotes: ["this sentence is nowhere in the contract"],
  reason: "",
});

class Counting implements TierModel {
  calls = 0;
  constructor(
    readonly model: string,
    private readonly answers: string[],
  ) {}
  complete() {
    this.calls++;
    return Promise.resolve({
      text: this.answers[Math.min(this.calls - 1, this.answers.length - 1)] ?? "",
      usage: { inputTokens: 1_000, outputTokens: 100 },
    });
  }
}

function check(
  store: MemoryAnswerStore,
  small: Counting,
  large: Counting,
  options: { tenant?: string; passages?: string[]; cache?: CheckCache } = {},
) {
  const passages = options.passages ?? PASSAGES;
  return routedCheck({
    rule: RULE,
    passages,
    risk: "low",
    policy: POLICIES.broken,
    tiers: { small, large },
    nonce: () => "abcdefghijklmnop0123",
    cache:
      options.cache ??
      exactCheckCache(
        store,
        { tenantId: options.tenant ?? "a", promptVersion: "check/1", rulebookVersion: "nda@1" },
        RULE,
        passages,
        3_600,
      ),
  });
}
const models = (small: string[], large: string[] = [good]) => ({
  small: new Counting("@cf/google/gemma-4-26b-a4b-it", small),
  large: new Counting("@cf/openai/gpt-oss-120b", large),
});

describe("routedCheck with a cache", () => {
  it("serves the second identical check from the cache: no call, no Neurons", async () => {
    const store = new MemoryAnswerStore();
    const m = models([good]);
    const first = await check(store, m.small, m.large);
    expect(first.calls.map((c) => c.cached)).toEqual([false]);
    expect(first.neurons).toBeGreaterThan(0);
    const second = await check(store, m.small, m.large);
    expect(m.small.calls).toBe(1);
    expect(second.calls).toEqual([
      expect.objectContaining({ tier: "small", cached: true, neurons: 0, usage: null }),
    ]);
    expect(second.neurons).toBe(0);
    expect(second.result.ok && second.result.verdict).toBe("agrees");
  });

  it("does not share answers between tenants", async () => {
    const store = new MemoryAnswerStore();
    const m = models([good]);
    await check(store, m.small, m.large, { tenant: "a" });
    const other = await check(store, m.small, m.large, { tenant: "b" });
    expect(m.small.calls).toBe(2);
    expect(other.calls[0]?.cached).toBe(false);
    expect(store.entries.size).toBe(2);
  });

  it("never saves a claim without a findable quote, or a broken answer", async () => {
    const store = new MemoryAnswerStore();
    const m = models([invented], ["not json"]);
    await check(store, m.small, m.large);
    expect(store.entries.size).toBe(0);
  });

  it("saves the large answer, so a repeat skips the large call but asks the small one again", async () => {
    const store = new MemoryAnswerStore();
    const m = models([invented], [good]);
    const first = await check(store, m.small, m.large);
    expect(first.tier).toBe("large");
    expect(store.entries.size).toBe(1);
    const second = await check(store, m.small, m.large);
    expect(m.small.calls).toBe(2);
    expect(m.large.calls).toBe(1);
    expect(second.calls.map((c) => [c.tier, c.cached])).toEqual([
      ["small", false],
      ["large", true],
    ]);
  });

  it("ignores a saved answer whose quote is no longer in the passages", async () => {
    const store = new MemoryAnswerStore();
    const m = models([good]);
    // Save under the key of the NEW passages, with an answer quoting text they do not contain.
    const changed = ["Unrelated passage about payment.", "Another unrelated one."];
    const cache = exactCheckCache(
      store,
      { tenantId: "a", promptVersion: "check/1", rulebookVersion: "nda@1" },
      RULE,
      changed,
      60,
    );
    await cache.save("small", "@cf/google/gemma-4-26b-a4b-it", good);
    const out = await check(store, m.small, m.large, { passages: changed, cache });
    expect(m.small.calls).toBe(1);
    expect(out.calls[0]?.cached).toBe(false);
  });

  it("a failing cache never fails the check", async () => {
    const store = new MemoryAnswerStore();
    const m = models([good]);
    const broken: CheckCache = {
      lookup: () => Promise.reject(new Error("kv down")),
      save: () => Promise.reject(new Error("kv down")),
    };
    const out = await check(store, m.small, m.large, { cache: broken });
    expect(out.result.ok && out.result.verdict).toBe("agrees");
    expect(m.small.calls).toBe(1);
  });
});
