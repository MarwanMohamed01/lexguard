// The account-wide and per-tenant daily Neuron budget and the kill switch (T15, T16, D66), on the
// real local D1 (migrations applied, including 0011).
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  DAILY_EXTRACT_NEURONS,
  DEFAULT_LIMITS,
  limitsFrom,
  remainingNeurons,
  reserveNeurons,
  settleStatements,
  TENANT_DAILY_NEURONS,
} from "../src/budget";

let n = 0;
/** A fresh day per test, so tests never share rows. */
const freshDay = () => `2099-01-${String(++n).padStart(2, "0")}`;

async function spent(day: string, tenant?: string) {
  const row =
    tenant === undefined
      ? await env.DB.prepare("SELECT neurons FROM neuron_budget WHERE day = ?")
          .bind(day)
          .first<{ neurons: number }>()
      : await env.DB.prepare(
          "SELECT neurons FROM tenant_neuron_budget WHERE tenant_id = ? AND day = ?",
        )
          .bind(tenant, day)
          .first<{ neurons: number }>();
  return row?.neurons ?? 0;
}

describe("reserveNeurons", () => {
  it("reserves in the account row and the tenant row together", async () => {
    const day = freshDay();
    expect(await reserveNeurons(env.DB, "acme", day, 40, DEFAULT_LIMITS)).toBeNull();
    expect(await reserveNeurons(env.DB, "acme", day, 2, DEFAULT_LIMITS)).toBeNull();
    expect(await spent(day)).toBe(42);
    expect(await spent(day, "acme")).toBe(42);
  });

  it("refuses past the tenant's share and moves neither row; another tenant still gets its own", async () => {
    const day = freshDay();
    const limits = { ...DEFAULT_LIMITS, perTenant: 100 };
    expect(await reserveNeurons(env.DB, "acme", day, 90, limits)).toBeNull();
    expect(await reserveNeurons(env.DB, "acme", day, 11, limits)).toBe("tenant_budget");
    expect(await spent(day)).toBe(90);
    expect(await spent(day, "acme")).toBe(90);
    // Exactly at the share is allowed.
    expect(await reserveNeurons(env.DB, "acme", day, 10, limits)).toBeNull();
    // The point of T15: one tenant's spending does not stop another.
    expect(await reserveNeurons(env.DB, "globex", day, 100, limits)).toBeNull();
    expect(await spent(day, "globex")).toBe(100);
    expect(await spent(day)).toBe(200);
  });

  it("refuses past the account cap and moves neither row", async () => {
    const day = freshDay();
    const limits = { ...DEFAULT_LIMITS, total: 100, perTenant: 100 };
    expect(await reserveNeurons(env.DB, "acme", day, 60, limits)).toBeNull();
    expect(await reserveNeurons(env.DB, "globex", day, 41, limits)).toBe("daily_budget");
    expect(await spent(day)).toBe(60);
    expect(await spent(day, "globex")).toBe(0);
    expect(await reserveNeurons(env.DB, "globex", day, 40, limits)).toBeNull();
    expect(await spent(day)).toBe(100);
  });

  it("refuses everything while the kill switch is on, writing nothing", async () => {
    const day = freshDay();
    expect(
      await reserveNeurons(env.DB, "acme", day, 1, { ...DEFAULT_LIMITS, killSwitch: true }),
    ).toBe("kill_switch");
    expect(await spent(day)).toBe(0);
    expect(
      await env.DB.prepare("SELECT count(*) AS c FROM neuron_budget WHERE day = ?")
        .bind(day)
        .first<{ c: number }>(),
    ).toEqual({ c: 0 });
  });

  it("settles both rows by the real cost, never below zero", async () => {
    const day = freshDay();
    await reserveNeurons(env.DB, "acme", day, 50, DEFAULT_LIMITS);
    await env.DB.batch(settleStatements(env.DB, "acme", day, -38));
    expect(await spent(day)).toBe(12);
    expect(await spent(day, "acme")).toBe(12);
    await env.DB.batch(settleStatements(env.DB, "acme", day, -100));
    expect(await spent(day)).toBe(0);
    expect(await spent(day, "acme")).toBe(0);
  });

  it("tells what a tenant may still spend: the smaller of its share and the account's rest", async () => {
    const day = freshDay();
    const limits = { ...DEFAULT_LIMITS, total: 500, perTenant: 300 };
    expect(await remainingNeurons(env.DB, "acme", day, limits)).toBe(300);
    await reserveNeurons(env.DB, "globex", day, 250, limits);
    expect(await remainingNeurons(env.DB, "acme", day, limits)).toBe(250);
    await reserveNeurons(env.DB, "acme", day, 200, limits);
    expect(await remainingNeurons(env.DB, "acme", day, limits)).toBe(50);
    expect(await remainingNeurons(env.DB, "acme", day, { ...limits, killSwitch: true })).toBe(0);
  });
});

describe("limitsFrom", () => {
  it("reads the switch: only off or empty runs", () => {
    for (const off of [undefined, "", "off", " OFF "])
      expect(limitsFrom({ KILL_SWITCH: off }).killSwitch).toBe(false);
    for (const on of ["on", "ON", "yes", "true", "1", "of"])
      expect(limitsFrom({ KILL_SWITCH: on }).killSwitch).toBe(true);
  });

  it("reads the tenant share, capped by the account cap, defaulting on nonsense", () => {
    expect(limitsFrom({}).perTenant).toBe(3_000);
    expect(TENANT_DAILY_NEURONS).toBe(3_000);
    expect(limitsFrom({ TENANT_DAILY_NEURONS: "1500" }).perTenant).toBe(1500);
    expect(limitsFrom({ TENANT_DAILY_NEURONS: "0" }).perTenant).toBe(0);
    expect(limitsFrom({ TENANT_DAILY_NEURONS: "999999" }).perTenant).toBe(DAILY_EXTRACT_NEURONS);
    for (const bad of ["", " ", "abc", "-5", "Infinity"])
      expect(limitsFrom({ TENANT_DAILY_NEURONS: bad }).perTenant).toBe(TENANT_DAILY_NEURONS);
    expect(limitsFrom({}).total).toBe(DAILY_EXTRACT_NEURONS);
  });

  it("is what the deployed settings say: switch off, share 3,000", () => {
    expect(limitsFrom(env)).toEqual({ total: 6_000, perTenant: 3_000, killSwitch: false });
  });

  it("reaches the review job from the Worker's settings", async () => {
    const { reviewServices } = await import("../src/reviewing");
    expect(reviewServices(env).limits).toEqual(limitsFrom(env));
    expect(reviewServices({ ...env, KILL_SWITCH: "on" }).limits?.killSwitch).toBe(true);
  });
});
